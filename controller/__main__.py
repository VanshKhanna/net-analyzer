"""Start the local controller with the source of the capture host."""

import argparse
import logging
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from worker.common import CONTRACTS, contract_validator, read_json, registry_entry

from .api import RunServer


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m controller")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8080, type=int)
    parser.add_argument("--source", required=True, help="Registry ID of the capture host's vantage point.")
    parser.add_argument("--sources", type=Path, default=CONTRACTS / "sources.json", help="Operator source registry.")
    parser.add_argument("--backend", choices=("local", "aws"), default="local")
    parser.add_argument("--interface", default="any" if sys.platform.startswith("linux") else None,
                        help="tcpdump interface. Defaults to any on Linux.")
    args = parser.parse_args()
    if args.backend == "local" and not args.interface:
        parser.error("Pass --interface with the tcpdump interface for this vantage point.")

    try:
        source = registry_entry(args.sources, args.source, "source")
        source_error = next(contract_validator("sourceRegion").iter_errors(source), None)
        if source_error:
            parser.error(f"Invalid source at {source_error.json_path}: {source_error.message}")
        targets = read_json(CONTRACTS / "targets.json")
        fixtures = [read_json(path) for path in sorted((CONTRACTS / "fixtures").glob("*.json"))]

        if args.backend == "aws":
            from .cloud import CloudRuns

            logging.basicConfig(level=logging.INFO)
            with RunServer((args.host, args.port), source, targets, fixtures,
                           runs=CloudRuns(source, targets),
                           live_enabled=os.environ.get("LIVE_RUNS_ENABLED", "true") == "true") as server:
                server.serve_forever()
            return

        from worker.analyze import analyze_run
        from worker.capture import capture_run

        def measure(source, preset):
            with TemporaryDirectory(prefix="net-analyzer-") as scratch:
                capture = capture_run(source, preset, Path(scratch), args.interface)
                return read_json(analyze_run(capture))

        with RunServer((args.host, args.port), source, targets, fixtures, measure) as server:
            print(f"Net Analyzer API listening at http://{args.host}:{server.server_port}", flush=True)
            server.serve_forever()
    except (OSError, ValueError, ImportError) as error:
        parser.exit(1, f"controller: {error}\n")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
