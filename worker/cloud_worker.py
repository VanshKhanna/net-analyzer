"""Run one preset at a time from the regional SQS queue."""

import json
import logging
import os
import signal
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event

from .analyze import analyze_run
from .capture import capture_run
from .cloud_runs import CloudServices
from .common import CONTRACTS, RunFailure, read_json, registry_entry, write_json
from .runner import run_sqs_worker


def process(aws, source, targets, interface, delivery):
    run = aws.store.get(delivery.get("runId"))
    if not run or run["status"] in {"done", "failed"}:
        return
    if run["deadline"] <= int(time.time()) and (
        run["status"] == "queued" or run["leaseUntil"] <= int(time.time())
    ):
        aws.store.complete(run, error={"code": "TIMEOUT", "message": "The run expired before completion."})
        return
    run = aws.store.claim(run)
    if not run:
        # Leave this delivery for SQS retry if another attempt still owns it.
        raise RuntimeError("Could not claim an active run")

    preset = targets.get(run["target"]["id"])
    if not preset:
        aws.store.complete(run, error={"code": "INVALID_URL", "message": "The preset is no longer available."})
        return
    prefix = f"runs/{run['runId']}/{run['attempt']}"
    limits = json.loads(run["job"])["limits"]
    try:
        with TemporaryDirectory(prefix="net-analyzer-") as scratch:
            directory = capture_run(source, preset, Path(scratch), interface,
                                    max_bytes=limits["maxBytes"], max_seconds=limits["maxSeconds"])
            result_path = analyze_run(directory)
            result = read_json(result_path)
            write_json(result_path, {**result, "runId": run["runId"], "createdAt": run["createdAt"],
                                     "startedAt": run["startedAt"]})
            for filename, content_type in (("capture.pcap", "application/vnd.tcpdump.pcap"),
                                           ("result.json", "application/json")):
                with (directory / filename).open("rb") as file:
                    aws.s3.put_object(Bucket=aws.bucket, Key=f"{prefix}/{filename}", Body=file, ContentType=content_type)
    except RunFailure as failure:
        aws.store.complete(run, error={"code": failure.code, "message": str(failure)})
        logging.info("Run %s failed with %s", run["runId"], failure.code)
        return
    aws.store.complete(run, result_key=f"{prefix}/result.json")
    logging.info("Run %s completed with %s bytes", run["runId"], result["layers"]["application"]["bytes"]["value"])


def main():
    logging.basicConfig(level=logging.INFO)
    source = registry_entry(CONTRACTS / "sources.json", os.environ["SOURCE_ID"], "source")
    targets = {target["id"]: target for target in read_json(CONTRACTS / "targets.json")}
    aws = CloudServices(source["id"])
    routes = Path("/proc/net/route").read_text().splitlines()[1:]
    interface = next(fields[0] for row in routes if (fields := row.split())[1] == "00000000")
    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    run_sqs_worker(aws.sqs, aws.queue_url, lambda job: process(aws, source, targets, interface, job), stop)


if __name__ == "__main__":
    main()
