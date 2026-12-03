"""Command-line entry point for live capture and offline analysis."""

import argparse
import signal
import sys
from pathlib import Path

from .common import CONTRACTS, RunFailure, read_json


def registry_entry(path: Path, item_id: str, kind: str) -> dict:
    entries = read_json(path)
    if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
        raise ValueError(f"{path} must contain a JSON array of {kind} presets.")
    matches = [entry for entry in entries if entry.get("id") == item_id]
    if not matches:
        available = ", ".join(str(entry.get("id")) for entry in entries)
        raise ValueError(f"Unknown {kind} ID {item_id!r}. Available IDs: {available}.")
    if len(matches) > 1:
        raise ValueError(f"{path} contains multiple entries for {kind} ID {item_id!r}.")
    return matches[0]


def interrupt_on_termination(_signum, _frame) -> None:
    raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m worker")
    commands = parser.add_subparsers(dest="command", required=True)
    capture = commands.add_parser("capture", help="Make one live request and save its capture.")
    capture.add_argument("--source", required=True, help="Registry ID of the machine's actual vantage point.")
    capture.add_argument("--target", required=True, help="Target preset ID.")
    capture.add_argument("--sources", type=Path, default=CONTRACTS / "sources.json", help="Operator source registry.")
    capture.add_argument("--targets", type=Path, default=CONTRACTS / "targets.json", help="Operator target registry.")
    capture.add_argument("--out", type=Path, default=Path("runs"), help="Parent directory for captures.")
    capture.add_argument("--interface", default="any" if sys.platform.startswith("linux") else None,
                         help="tcpdump interface. Defaults to any on Linux.")
    capture.add_argument("--max-bytes", type=int, help="Lower the response size cap.")
    capture.add_argument("--max-seconds", type=float, help="Lower the run deadline.")
    analyze = commands.add_parser("analyze", help="Write a RunResult from a saved capture.")
    analyze.add_argument("directory", type=Path, help="Directory containing capture.json and capture.pcap.")
    args = parser.parse_args(argv)

    try:
        if args.command == "capture":
            from .capture import MAX_BYTES, MAX_SECONDS, capture_run

            if not args.interface:
                raise ValueError("Pass --interface with the tcpdump interface for this vantage point.")
            source = registry_entry(args.sources, args.source, "source")
            preset = registry_entry(args.targets, args.target, "target")
            path = capture_run(
                source, preset, args.out, args.interface,
                max_bytes=args.max_bytes if args.max_bytes is not None else MAX_BYTES,
                max_seconds=args.max_seconds if args.max_seconds is not None else MAX_SECONDS,
            )
        else:
            from .analyze import analyze_run

            path = analyze_run(args.directory)
    except RunFailure as error:
        print(f"{error.code}: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"{args.command}: {error}", file=sys.stderr)
        return 1
    except ImportError as error:
        print(f"{error}. Install worker/requirements.txt before running the worker.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Run interrupted.", file=sys.stderr)
        return 130

    print(path)
    return 0


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt_on_termination)
    raise SystemExit(main())
