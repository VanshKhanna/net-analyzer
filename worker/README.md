# Net Analyzer measurement CLI

`capture` makes a live HTTPS request and records its packets and timings. `analyze` replays a saved capture and writes a schema-validated `RunResult`.

## Run locally with Python

From the repository root, set up Python 3.10 or newer and make sure `tcpdump --version` works. The capture process needs permission to read packets on the selected interface. The [Docker walkthrough](#run-locally-with-docker) is an alternative if your host cannot run `tcpdump`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r worker/requirements.txt
```

Create a source registry for the machine making the request. The example uses Seattle coordinates. Update the label and location to match your own vantage point so the distance and propagation estimates are meaningful. The `runs/` directory is ignored by Git.

```sh
mkdir -p runs
cat > runs/local-sources.json <<'JSON'
[
  {
    "id": "local",
    "label": "Local machine",
    "region": "local",
    "location": {
      "lat": 47.6062,
      "lon": -122.3321,
      "city": "Seattle",
      "country": "US",
      "source": "registry",
      "confidence": "low"
    }
  }
]
JSON
```

On Linux, use `any` for the interface. On macOS, run `tcpdump -D` and set `interface` to the interface carrying the request, such as `en0`. Then capture the Tokyo small preset and analyze the directory printed by the capture command.

```sh
interface=any
run_dir=$(.venv/bin/python -m worker capture \
  --sources runs/local-sources.json --source local --target ap-northeast-1-small \
  --interface "$interface" --out runs) \
  && .venv/bin/python -m worker analyze "$run_dir"
```

The four built-in preset IDs are `us-east-1-small`, `us-east-1-large`, `ap-northeast-1-small`, and `ap-northeast-1-large`. The small download is 51,200 bytes and the large one is 5,120,000 bytes. Supply `--targets` to use an operator-managed target registry. [AWS Speed Comparison Tool documentation](https://docs.aws.amazon.com/global-accelerator/latest/dg/introduction-speed-comparison-tool.html)

## Run locally with Docker

Create `runs/local-sources.json` as shown above. The container includes Python and `tcpdump` and uses the Linux `any` interface by default. Both commands mount the same output directory, and analysis runs with networking disabled.

```sh
docker build -f worker/Dockerfile -t net-analyzer-worker .
run_dir=$(docker run --rm -v "$PWD/runs:/runs" net-analyzer-worker capture \
  --sources /runs/local-sources.json --source local \
  --target ap-northeast-1-small --out /runs) \
  && docker run --rm --network none -v "$PWD/runs:/runs" \
    net-analyzer-worker analyze "$run_dir"
```

The capture and result files are under `./runs/<run-id>/` on the host. On Linux, the container's default user owns the capture files.

## Output

- `capture.pcap` contains the request's TCP flow. Packets are captured with a 160-byte snapshot length. Keep this file private, especially for plaintext HTTP.
- `capture.json` records the resolved peer, DNS and HTTP timings, response status and size, and capture information.
- `result.json` is the schema-validated [RunResult](../contracts/types.ts) produced by `analyze`. The command can replay a saved capture without networking.

Capture prints the run directory on success. Failures print an error code to stderr, exit nonzero, and leave no published run directory. Responses are capped at 50 MB, the run deadline at 30 seconds, and pcap storage below 16 MiB. `--max-bytes` and `--max-seconds` lower the run limits.

The TCP RTT comes from the SYN exchange. Delivery rounds use cumulative TCP acknowledgments and estimate outstanding data at the worker. With TLS, these count TCP payload bytes, including TLS overhead. Packet counts describe the capture, and segment counts are marked as inferred when network offload combined segments.

## Fargate probe

For the Fargate probe in [the design](../DESIGN.md#51-mvp), run the image as a one-off task in Oregon with `--source us-west-2 --target ap-northeast-1-small` and use an output path that persists after task exit. Run `analyze` against those files and inspect the TCP handshake, reported capture drops, and `layers.network.groMerged` before selecting the worker platform.
