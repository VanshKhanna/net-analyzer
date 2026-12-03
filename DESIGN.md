# Net Analyzer — Design

> Pick where a request starts and where it goes. Run it live, in an isolated container, and watch the effect move through every layer, from the speed of light up to time-to-first-byte.

**Theme:** Exploration & Understanding. The product is the learning experience; the platform underneath makes every run a clean, controlled, safe experiment.

**Scope rule:** this doc designs the **full product**; the **MVP** builds a subset of it. The MVP's architecture and contracts are the full ones, so every extension plugs in without changing the API, the worker interface or the data model.

---

## 0. Core requirements

| # | Requirement | Why it matters | MVP | Where |
|---|---|---|---|---|
| R1 | **Across-layers view** | The lesson is the causal chain (distance → RTT → handshakes → time to first byte). One layer alone breaks it. | ✅ Built | §4, §5 |
| R2 | **Request isolation** | Intuition needs clean cause → effect. Shared state or shared bandwidth makes results lie. | ✅ Built | §1.3 |
| R3 | **Live requests** | Real packets, not simulations or estimates. | ✅ Built | §1, §5 |
| R4 | **Custom endpoints: source and target** | Choosing *where the request starts* is what a user can't do from their laptop; choosing *where it goes* lets them test their own questions. | ⏳ **Hardcoded** source and targets from the registries. Contracts, scheduler and worker already carry custom refs; enabling them is an extension. | §1, §4, §5.2 |
| R5 | **Security against misuse** | A public service that makes live requests from cloud machines is an abuse magnet (SSRF, traffic generation, cost exhaustion). | ✅ Controls for presets built; custom-target controls designed and required before R4 ships | §2 |

---

## 1. Architecture

### 1.1 Full version

```
                ┌──────────────────────── Controller (home region) ────────────────────────┐
Browser ─HTTPS─▶│ Edge: CloudFront + WAF (rate limits, bot challenge)                       │
(static web)    │ API ─▶ Validator ─▶ Run store ◀─ Scheduler ─▶ Dispatcher (per source region)│
                └───────────────────────────────────────────────┬──────────────────────────┘
                                         job (to the chosen source region)
                ┌──────────────────────────────┬────────────────┴─────────────┐
          Worker pool: us-west-2      Worker pool: ap-northeast-1      Worker pool: …
          (1 run per container, own ENI, locked-down egress)
          resolve+verify → capture → analyze → explain → RunResult
                        │ live traffic
                   Target (preset or custom URL)
```

| Component | Responsibility |
|---|---|
| **Web** | Static UI; talks only to the public API (§4). |
| **Edge** | HTTPS, WAF rate limits, bot challenge on run creation. |
| **Controller** | Public API, request validation, run store, scheduler. Owns concurrency (capacity **X** per source region) and per-target rate limits. |
| **Dispatcher** | Pluggable, per source region. `WarmPool`: always-on workers pull from a regional queue (no cold start). `OnDemand`: fresh container per run via ECS `RunTask` (strongest isolation, ~30–60 s start). |
| **Worker** | Runs one measurement at a time in its own task and network interface. Re-validates the target at connect time. Same code in both modes: `worker --loop` or `worker --run-id <id>`. |
| **Regional worker module** | A Terraform module instantiated once per source region. Adding a source region is one module block. |
| **Run store / artifact store** | Run status and results (central); pcaps (central S3). |
| **Registries** | `sources.json` and `targets.json`: data, not code. |

### 1.2 MVP (base layer)

| Full version | MVP |
|---|---|
| Capacity X per region | **1** |
| WarmPool + OnDemand | **WarmPool**: one always-on worker |
| User-chosen source region | **Hardcoded: `us-west-2`** (one instance of the regional worker module) |
| User-chosen target (preset or custom URL) | **Hardcoded presets** from `targets.json`; `POST /api/runs` with `kind: "custom"` returns `400` until the feature flag is on |
| Run store | DynamoDB `runs` |
| Job queue | One SQS queue for the source region; one worker consumes one message at a time → concurrency 1 by construction |
| Artifact store | S3 |

Controller: ECS Fargate service in `us-west-2` behind ALB + CloudFront + WAF. Worker: one Fargate service, deployed through the regional worker module, in a dedicated VPC with no route to anything internal. Adding a source region later is one more module block plus a registry entry.

**What "hardcoded" means here:** sources and targets come from the registries and are picked by id, never typed in. The code paths stay general: the scheduler already routes by `sourceId`, the worker already receives a `ResolvedTarget`, and the contracts already define `TargetRef` as preset-or-custom.

### 1.3 Isolation (R2)

- The worker never shares its network interface with web traffic or another run.
- Fresh connection state per run: no TCP metrics cache, DNS cache or TLS session reuse unless the run asks for "warm."
- Fixed task size per region, so the vantage point is constant across runs.
- Parsing happens after the transfer, so it doesn't compete for CPU with the measurement.

### 1.4 Run lifecycle

```
POST /api/runs {sourceId, target}
  → edge: WAF rate limit + bot token check
  → controller: validate URL, resolve DNS, check IP denylist, per-target rate limit, queue cap
  → run{status: queued} → enqueue to source region
worker claims job → run{status: running}
  → re-resolve + re-check IP, pin it → tcpdump start → request (caps) → tcpdump stop
  → analyze → explain → RunResult{done | failed} (+ headers-only pcap to S3)
browser polls GET /api/runs/{id} every 1 s
```

---

## 2. Security and misuse prevention (R5)

Principles: **validate twice** (controller and worker), **enforce at the network layer too** (code can have bugs), **return metrics only**, **cap everything**.

**In the MVP**, targets come only from the registry, so SSRF, open-proxy and victim-traffic threats are closed by construction. The MVP still builds the controls that protect the service itself (edge rate limits, queue cap, size and time caps, budget alert, kill switch, minimal IAM, locked-down worker VPC), because they are cheap and are the right architecture. Every control marked **custom** must ship before custom endpoints are enabled.

| Threat | Controls |
|---|---|
| **SSRF** (custom): reaching internal or cloud-metadata addresses | Only `http`/`https`, ports 80/443. Resolve DNS ourselves; block loopback, private (RFC 1918), link-local `169.254.0.0/16` (EC2 metadata and the ECS task-metadata endpoint), CGNAT `100.64.0.0/10`, multicast, reserved, IPv6 ULA/link-local, IPv4-mapped IPv6. **Connect to the IP that was checked** (defeats DNS rebinding). No redirects in MVP. Workers run in a dedicated VPC with no peering and egress only to 80/443; VPC endpoints for SQS/DynamoDB/S3. |
| **Open proxy / content laundering** (custom) | Bodies are streamed and discarded, never stored or returned. Response headers are reduced to names and sizes. Custom-target pcaps are **headers only** (`tcpdump -s 128`); no TLS key log for custom targets. |
| **Traffic generation against a victim** (custom) | Per-target-host limit across all users (e.g. N runs/minute), per-client limit, small global capacity, fixed worker counts with no autoscaling. Requests send an identifying `User-Agent` with a contact URL. |
| **Cost exhaustion** | Max download size (e.g. 50 MB), max run time (e.g. 30 s), max pcap size, queue cap (`429` when full). AWS budget alert plus a **kill switch** that turns off live runs; the site falls back to fixtures. |
| **Bots / scripted abuse** | MVP: WAF rate-based rules at the edge. Custom: bot challenge (WAF CAPTCHA or Turnstile) on `POST /api/runs` for custom targets. Presets don't need it. Optional: custom targets require an access code (useful for review: the code goes in the submission email). |
| **Privilege escalation from a worker** | Worker IAM role can only write to its own table rows and S3 prefix and read its queue. No `NET_ADMIN`. No secrets in the container. |
| **Web basics** | HTTPS only, same-origin API, strict CSP, server-side validation of every input, no secrets in the frontend. |
| **Audit** | Log every run (hashed client IP, source, target host, resolved IP, bytes, outcome). Denylists for hosts and clients can be changed without redeploying. |

---

## 3. Measurement correctness for custom targets

Not in the MVP (preset locations and sizes come from the registry). Required when custom targets ship.

| Issue | Handling |
|---|---|
| Unknown target location | GeoIP lookup (bundled database, e.g. MaxMind GeoLite2); `location.source = "geoip"` with a confidence level. |
| CDN / anycast | Detect known CDN networks by IP range/ASN. Mark the distance as "to the nearest edge, not the origin," lower confidence, and say so in the explanation. |
| Unknown size | Measure the bytes received; respect the size cap. |
| Redirects | Not followed in MVP; reported as a result ("this URL redirects to …"). |

---

## 4. Contracts: frontend ↔ backend (freeze first)

The UX track builds entirely against these types and the fixtures. Times are **milliseconds from run start on the capture clock**. Application phases are **durations, not cumulative**.

### 4.1 Contract files

- [TypeScript types](contracts/types.ts) define the public API payloads and the controller-to-worker job.
- [Run result schema](contracts/run-result.schema.json) validates the payload returned for a completed run.
- [Source registry](contracts/sources.json), [target registry](contracts/targets.json), and [fixture runs](contracts/fixtures/) let the UX render and compare runs before the live API is available.

The worker measures DNS while resolving the address it will pin for the request. `serverWait` covers the interval from request start to the first response byte, including network transit. `transport.rounds[].bytesDelivered` is cumulative. `pctOfPhysics` is measured RTT divided by the modeled minimum RTT, expressed as a percentage.

A `null` metric means that the capture does not support a value or the metric does not apply. A reported zero is a value. A plain HTTP response has `null` for `tlsVersion` and `phases.tlsHandshake`.

### 4.2 Public API

| Method | Path | Returns | Notes |
|---|---|---|---|
| GET | `/api/sources` | `SourceRegion[]` | Source picker |
| GET | `/api/targets` | `PresetTarget[]` | Preset picker |
| GET | `/api/fixtures` | `RunResult[]` | First-load view and demo mode |
| POST | `/api/runs` | `202 CreateRunResponse` | Body `RunRequest`. `RunError` for `400` invalid, `403` blocked, or `429` rate-limited or queue full |
| GET | `/api/runs/{id}` | `RunDetailsResponse` | `RunResult` once `done` |
| GET | `/api/runs?limit=20` | `RunSummary[]` | Recent runs, to pick two for comparison |
| GET | `/api/status` | `SourceStatusResponse` | Busy indicator per source |

Comparison is client-side: fetch two `RunResult`s and diff them.

### 4.3 Seeds and fixtures

The MVP source is `us-west-2`. Live presets use the direct regional HTTPS endpoints from the AWS Global Accelerator Speed Comparison Tool. Each region offers a 50 KB download (51,200 bytes) and a 5 MB download (5,120,000 bytes). The connections terminate at regional Application Load Balancers in `us-east-1` and `ap-northeast-1`. [AWS Speed Comparison Tool documentation](https://docs.aws.amazon.com/global-accelerator/latest/dg/introduction-speed-comparison-tool.html)

Each file in `contracts/fixtures/` contains one synthetic `RunResult`. The UX should identify these runs as demo data. The fixtures model 4 KB and 25 MB transfers.

| Fixture | Source → target | Regime |
|---|---|---|
| `near-small` | us-west-2 → us-east-1, small | baseline |
| `far-small` | us-west-2 → ap-northeast-1, small | latency |
| `near-large` | us-west-2 → us-east-1, 25 MB | bandwidth |
| `far-large` | us-west-2 → ap-northeast-1, 25 MB | window |

### 4.4 Internal: controller ↔ worker

- **Job** (regional queue message, or `RUN_ID` env): `{ runId, sourceId, target: ResolvedTarget, limits: { maxBytes, maxSeconds }, options: {} }`. `options` is reserved for extensions.
- The worker writes `RunResult` to the run store and the pcap to S3. The controller never parses packets.

---

## 5. Backend implementation (worker pipeline)

```
verify (I/O)  ──▶  capture (I/O)  ──▶  analyze (pure)  ──▶  explain (pure)  ──▶  RunResult
```

### 5.1 MVP

| Piece | What it does | Fills |
|---|---|---|
| **Target verification** | Resolve, check against the denylist, pin the IP, apply limits. Runs for presets too, so the custom path is the same code. | `resolvedTarget` |
| **Request capture** | pycurl to the pinned IP: phase timings, HTTP version, status, TLS version, byte count. Body discarded while streaming. Key log only for preset targets. | `application` |
| **Live packet capture** | `tcpdump` filtered to target IP + local port, written to file, started before and stopped after the request. Snaplen limited for custom targets. | raw pcap |
| **Packet analyzer** | Handshake timing, RTT samples, MSS, window scale, segments, retransmits, data in flight per round trip, TTL → hops, packet counts, header overhead. Detects GRO-merged packets and reconstructs segment counts. | `transport`, `network` |
| **Location + physics** | Registry location (GeoIP and CDN detection arrive with custom targets), great-circle distance, speed-of-light minimum RTT, % of physics limit, serialization. All `inferred`. | `physical` |
| **Timeline builder** | Merges request phases and packet events onto the capture clock. | `timeline` |
| **Explainer** | Rule-based regime from the run's own numbers; one sentence per layer plus a summary with actual values. Mentions CDN and low-confidence location. | `regime`, `explanations` |

**Gate (do first):** a test container on Fargate that answers the open infrastructure questions in §7.6. If capture fails, workers move to ECS on EC2; nothing else changes.

### 5.2 Good-to-have extensions (rough priority)

The first two complete R4 and turn the MVP into the full product.

| # | Extension | Plugs in at | Already in place | Still to build |
|---|---|---|---|---|
| 1 | **Custom source regions** | Regional worker module + `sources.json` | Scheduler routes by `sourceId`; `source` in every result | One module block and registry entry per region; source picker |
| 2 | **Custom target URLs** | `TargetRef { kind: "custom" }` | Contract, verification step, IP pinning, `ResolvedTarget` | Feature flag on; all §2 **custom** controls; §3 GeoIP + CDN detection; URL input + bot challenge in the UI |
| 3 | pcap download | `artifacts.pcapUrl` | Field in contract | Presigned S3 URL; headers-only for custom |
| 4 | TLS decryption (presets) | Analyzer | Key log captured | Decrypt and show HTTP inside packets |
| 5 | Repeat runs / variance | `options.repeat` | `options` reserved | Median and spread |
| 6 | Cold vs. warm | `options.warm` | `options` reserved | Reused connection skips handshakes |
| 7 | Hop view | Worker | `NET_RAW` | TCP traceroute |
| 8 | X > 1 / on-demand workers | Dispatcher | Dispatcher interface; `worker --run-id` | Worker count, or `OnDemand` dispatcher |
| 9 | Knobs | `options.knobs` | `options` reserved | Per-socket congestion control may work on Fargate (§7.1); initial window and injected latency/loss need `NET_ADMIN` → EC2 workers |
| 10 | QUIC / HTTP/3 | Capture + analyzer | — | TCP-vs-QUIC toggle |
| 11 | Redirect following | Verification | Verification step | Re-verify every hop, max 3 |

---

## 6. Parallel tracks

**Step 0 (shared, first):** land the contract files in §4 so UX can start with the fixtures, Platform can wire a stub worker, and Measurement can run the capture gate. Confirm the packet metrics the live worker can report before requiring them in the UI.

| Track | Scope | Builds against | Done when |
|---|---|---|---|
| **1. Platform** | Controller (API, validator, run store, scheduler, rate limits, kill switch), regional worker module (one instance), Terraform (CloudFront, WAF, ALB, ECS, SQS, DynamoDB, S3 targets, ECR, IAM, worker VPC, budget alert). Owns §7.3–§7.5 | Contracts; stub worker returning a fixture | Deployed URL: `POST /runs` with a preset → stub result through the real queue; `kind: "custom"` rejected while the flag is off |
| **2. UX** | Scenario picker (presets), run/queue/error states, layer stack, linked timeline, **compare view**, measured/inferred badges. Source picker and URL input designed but hidden behind the flag | Fixtures, then the live API | All four regimes obvious to a non-expert from fixtures |
| **3. Measurement** | Gate test (§7.6), target verification, request capture, packet capture, analyzer, physics, timeline, explainer. Owns §7.1–§7.2 | Contracts; local pcaps | `worker --run-id` produces a valid `RunResult` for all four presets |

**Shared ownership:** the IP denylist and URL validator live in one shared library, used by the controller (track 1) and the worker (track 3).

**Integration:** swap the stub worker for track 3, regenerate fixtures from real runs, check the UI against live results, run an abuse test (internal IPs, metadata address, DNS rebinding, oversized file, rate limits).

## 7. Risks

| Risk | Mitigation |
|---|---|
| Capture blocked on Fargate | Gate test first; fall back to EC2 workers |
| GRO shows 64 KB "packets" | Detect and reconstruct; `groMerged` flag for the UI |
| SSRF bypass via a validator bug | Network-layer enforcement in the worker VPC + double validation + abuse tests |
| Abuse or cost spike after launch | Edge rate limits, per-target limits, caps, budget alert, kill switch, fixtures fallback |
| Always-on worker cost per region | MVP keeps 2 regions on small tasks; on-demand mode later |
| Task bandwidth cap looks like the network | Worker ≥1 vCPU / 2 GB; check near-large against expectations |
| Misleading results for CDN targets | Detect and label; explainer says what the distance really means |

## 8. Repo layout

```
net-analyzer/
  DESIGN.md
  contracts/   types.ts, run-result.schema.json, sources.json, targets.json, fixtures/
  shared/      URL validator + IP denylist (used by controller and worker)
  controller/  API, scheduler, dispatchers, rate limits      (track 1)
  infra/       Terraform: edge, controller, modules/worker_region  (track 1)
  web/         frontend                                       (track 2)
  worker/      verify/, capture/, analyze/, explain/, gate/  (track 3)
```
