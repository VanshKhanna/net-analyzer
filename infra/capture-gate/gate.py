"""Run and validate the measurement worker on four private regional S3 objects."""

import json
import os
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from boto3 import Session
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from dpkt.tcp import TH_ACK, TH_SYN

from worker.analyze import analyze_run
from worker.capture import capture_run
from worker.common import CONTRACTS, RunFailure, read_json
from worker.packets import SEQ_MASK, SequenceCoverage, find_handshake, read_flow, sequence_offset


class GateCheckFailed(ValueError):
    """A capture assertion with a message safe for the gate log."""


def capture_metrics(directory: Path, expected_bytes: int) -> dict:
    capture = read_json(directory / "capture.json")
    request = capture["request"]
    if request["status"] != 200 or request["bytes"] != expected_bytes:
        raise GateCheckFailed(
            f"Expected HTTP 200 with {expected_bytes} bytes, got {request['status']} with {request['bytes']} bytes."
        )
    if capture["capture"]["dropped"] != 0:
        raise GateCheckFailed(f"Expected zero kernel capture drops, got {capture['capture']['dropped']}.")

    packets = read_flow(directory / "capture.pcap", capture)
    syn, syn_ack, _ = find_handshake(packets)
    if not syn or not syn_ack or not any(
        packet.outbound and packet.flags & (TH_SYN | TH_ACK) == TH_ACK and packet.t >= syn_ack.t
        and packet.ack == (syn_ack.seq + 1) & SEQ_MASK for packet in packets
    ):
        raise GateCheckFailed("The capture is missing the TCP handshake.")

    server_data = SequenceCoverage()
    for packet in packets:
        if not packet.outbound and packet.payload:
            start = sequence_offset(packet.seq, syn_ack.seq)
            server_data.add(start, start + packet.payload)
    if not server_data.ranges or server_data.ranges[0][0] != 0 or server_data.ranges[0][1] < expected_bytes:
        raise GateCheckFailed("The capture is missing part of the response TCP stream.")

    layers = read_json(analyze_run(directory))["layers"]
    network, transport = layers["network"], layers["transport"]
    return {
        "bytes": request["bytes"],
        "httpStatus": request["status"],
        "handshakeMs": transport["handshake"]["value"],
        "ttfbMs": request["timingsMs"]["firstByte"],
        "totalMs": request["timingsMs"]["total"],
        "packetsSent": network["packetsSent"]["value"],
        "packetsReceived": network["packetsReceived"]["value"],
        "kernelDrops": capture["capture"]["dropped"],
        "groMerged": network["groMerged"],
        "segmentCountSource": transport["segments"]["source"],
    }


def measure(s3, bucket: str, key: str, size: int, source: dict, preset: dict, interface: str) -> dict:
    args = {"Bucket": bucket, "Key": key}
    s3.put_object(**args, Body=bytes(size))
    url = s3.generate_presigned_url("get_object", Params=args, ExpiresIn=120)
    # Capture metadata contains the signed URL, so keep it on task-local storage.
    with TemporaryDirectory(prefix="net-analyzer-gate-") as scratch:
        directory = capture_run(source, {**preset, "url": url, "sizeBytes": size}, Path(scratch), interface)
        return capture_metrics(directory, size)


def main() -> int:
    source_id = os.environ["CAPTURE_GATE_SOURCE"]
    buckets = json.loads(os.environ["CAPTURE_GATE_BUCKETS"])
    sizes = json.loads(os.environ["CAPTURE_GATE_SIZES"])
    sources = {source["id"]: source for source in read_json(CONTRACTS / "sources.json")}
    presets = {preset["id"]: preset for preset in read_json(CONTRACTS / "targets.json")}
    # Fargate can name its routed task interface eth1.
    routes = Path("/proc/net/route").read_text().splitlines()[1:]
    interface = next(fields[0] for row in routes if (fields := row.split())[1] == "00000000")
    session = Session()
    config = Config(
        signature_version="s3v4", connect_timeout=5, read_timeout=45,
        retries={"mode": "standard", "total_max_attempts": 3},
    )
    failed = False
    for region, bucket in buckets.items():
        client = session.client(
            "s3", region_name=region, endpoint_url=f"https://s3.{region}.amazonaws.com", config=config,
        )
        with closing(client) as s3:
            for key, size in sizes.items():
                target_id = f"{region}-{Path(key).stem}"
                try:
                    metrics = measure(s3, bucket, key, size, sources[source_id], presets[target_id], interface)
                    print(json.dumps({"target": target_id, "passed": True, "interface": interface, **metrics}))
                except GateCheckFailed as error:
                    detail = str(error)
                except ClientError as error:
                    detail = error.response["Error"]["Code"]
                except RunFailure as error:
                    detail = error.code
                except (BotoCoreError, ValueError) as error:
                    # Underlying exceptions can include the signed URL.
                    detail = type(error).__name__
                else:
                    continue
                print(json.dumps({"target": target_id, "passed": False, "error": detail}))
                failed = True

    print(json.dumps({"captureGatePassed": not failed}))
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
