# Net Analyzer measurement CLI

`capture` makes a live HTTPS request and records its packets and timings. `analyze` replays a saved capture and writes a schema-validated `RunResult`.

## Run with Docker

From the repository root, create a source registry for the machine making the request. The example uses Seattle coordinates. Update the label and location to match your own vantage point so the distance and propagation estimates are meaningful. The `runs/` directory is ignored by Git.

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

Build the worker image, capture the Tokyo small preset, and analyze the saved run. The container includes Python and `tcpdump` and uses the Linux `any` interface by default. Both commands mount the same output directory, and analysis runs with networking disabled.

```sh
docker build -f worker/Dockerfile -t net-analyzer-worker .
run_dir=$(docker run --rm -v "$PWD/runs:/runs" net-analyzer-worker capture \
  --sources /runs/local-sources.json --source local \
  --target ap-northeast-1-small --out /runs) \
  && docker run --rm --network none -v "$PWD/runs:/runs" \
    net-analyzer-worker analyze "$run_dir"
```

The capture and result files are under `./runs/<run-id>/` on the host. On Linux, the container's default user owns the capture files.

The four built-in preset IDs are `us-east-1-small`, `us-east-1-large`, `ap-northeast-1-small`, and `ap-northeast-1-large`. The small download is 51,200 bytes and the large one is 5,120,000 bytes. Supply `--targets` to use an operator-managed target registry. [AWS Speed Comparison Tool documentation](https://docs.aws.amazon.com/global-accelerator/latest/dg/introduction-speed-comparison-tool.html)

## Run live comparisons in the browser

Create `runs/local-sources.json` and build the image as above. From the repository root, start the local HTTP controller with your source registry mounted read-only.

```sh
docker run --rm -p 127.0.0.1:8080:8080 \
  -v "$PWD/runs/local-sources.json:/config/sources.json:ro" \
  --entrypoint python net-analyzer-worker -m controller \
  --host 0.0.0.0 --source local --sources /config/sources.json
```

In a second terminal, run `cd web && npm ci && npm run dev`. Open the URL Vite prints, select **Live runs**, choose target regions A and B, and select **Run comparison**. The run measures every download size the two regions share, smallest first, and each **Download size** tab shows its progress. Once both measurements for a size finish, its tab displays the captured timeline and layer details. Choosing the same region for A and B compares that region's smallest and largest downloads instead. **Demo data** works with the controller stopped.

Vite proxies `/api` to `http://127.0.0.1:8080` in dev and preview. Set `NET_ANALYZER_API_URL` before starting Vite to use a different controller address. A hosted build expects `/api` on the same origin. The local controller runs one capture at a time, retains recent results in memory, and removes temporary captures after analysis.

## Output

- `capture.pcap` contains the request's TCP flow. Packets are captured with a 160-byte snapshot length. Keep this file private, especially for plaintext HTTP.
- `capture.json` records the resolved peer, DNS and HTTP timings, response status and size, and capture information.
- `result.json` is the schema-validated [RunResult](../contracts/types.ts) produced by `analyze`. The command can replay a saved capture without networking.

Capture prints the run directory on success. Failures print an error code to stderr, exit nonzero, and leave no published run directory. Responses are capped at 50 MB, the run deadline at 30 seconds, and pcap storage below 16 MiB. `--max-bytes` and `--max-seconds` lower the run limits.

The TCP RTT comes from the SYN exchange. Delivery rounds use cumulative TCP acknowledgments and estimate outstanding data at the worker. With TLS, these count TCP payload bytes, including TLS overhead. Packet counts describe the capture, and segment counts are marked as inferred when network offload combined segments.
