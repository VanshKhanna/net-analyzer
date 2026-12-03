# Net Analyzer: Design Rationale

**Prototype:** `<website_url>` · **Code:** `<repo link>` · **Video:** `<link>` · **Time spent:** ~`<N>` hours

Pick two destinations. Net Analyzer sends a real HTTPS request to each one from an isolated cloud container. It captures every packet and shows how the effect moves up the stack. Distance sets the round-trip time. The round-trip time sets the cost of the handshakes. The handshakes and transfer add up to the time the user waits.

The site opens in **Demo data** mode, so a reviewer sees results right away with no setup. **Live runs** makes real measurements from `us-west-2` to Virginia and Tokyo, with a 50 KB or 5 MB download.

---

## Why this theme and approach

**Theme 1: Exploration & Understanding.** Most engineers learn that "latency matters" as a rule of thumb. Few have seen the causal chain end to end: the speed of light sets a floor on RTT, and the TCP and TLS handshakes then pay that RTT several times before the first byte arrives. A large download pays it again for every slow-start round. Diagrams and simulations show this, but a learner can always doubt a model. Real packets are harder to argue with.

So the core interaction is a **comparison**. Two runs sit side by side, each broken into four layers (physical → network → transport → application) on a shared timeline. You learn by seeing what changes. Near and far small downloads show the effect of latency. Small and large downloads to the same place show where bandwidth and slow start take over.

## What's non-obvious

- **It's live, not simulated.** Each run is a real request with `tcpdump` running beside it. The tool measures RTT and delivery rounds from the packets. It does not estimate them.
- **Measured and inferred values are labeled.** Every metric is tagged `measured` or `inferred`. The physical layer is modeled: great-circle distance and a speed-of-light minimum RTT. The UI says so, and shows the measured RTT as a percentage of that physical limit.
- **The tool is honest about its instrument.** The cloud kernel merges packets (GRO) before capture. Without correction, the capture would show 64 KB "packets" that never crossed the wire. The analyzer detects merged packets, reconstructs segment counts from sequence numbers, and marks those counts as inferred.
- **The source matters as much as the target.** A user can't choose where a request starts from their laptop. A controlled cloud vantage point makes the experiment repeatable and is the starting point for letting users pick source regions.

## Key decisions and tradeoffs

| Decision | Why | Cost |
|---|---|---|
| **Contracts first** (`contracts/`: types, JSON schema, fixtures) | UI, controller and worker were built in parallel against frozen types. The same fixtures power demo mode. | Changing the schema means updating all three. |
| **One warm Fargate worker, runs in series** | Runs don't share bandwidth or connection state, so cause and effect stay clear. One SQS consumer enforces this. | No concurrency: a second visitor waits in the queue. An on-demand task per run is designed but not built. |
| **Capture gate before building on Fargate** (`infra/capture-gate/`) | Public reports disagreed on whether `tcpdump` works on Fargate. A disposable task tested this first, with EC2 as the fallback. | Fargate has no `NET_ADMIN`, so there are no knobs for injected loss or latency, or for congestion control. |
| **Preset targets only** | A public service that sends live requests from cloud machines invites SSRF and abuse. Fixed targets close those threats by design. | Users can't test their own URLs yet. The contracts already allow custom targets, and the API rejects them for now. |
| **Platform guardrails built anyway** | CloudFront + WAF rate limits, a private ALB that only CloudFront can reach (VPC origin), a worker VPC with egress only on 443, download and runtime caps, an optional budget alert, and a `live_runs_enabled` kill switch that falls back to demo mode. | More infrastructure than a demo strictly needs. |
| **Rule-based explanations** | Each sentence is generated from the run's own numbers, so it can't make up a claim. | Less fluent than LLM-written prose. |

**Known limits, disclosed rather than hidden:** DNS time comes from the VPC resolver and may be cached. Fargate hosts are shared, so some noise between runs can't be removed. The physical layer uses straight-line distance, not the real fiber path.

## With more time

1. **Custom source regions:** one Terraform module block and one registry entry per region. The scheduler already routes by `sourceId`.
2. **Custom target URLs:** a double-checked IP denylist, connections pinned to the checked IP to stop DNS rebinding, per-target rate limits, headers-only captures, and GeoIP and CDN detection so distances stay honest.
3. **Repeat runs and variance:** medians and spread instead of a single sample.
4. **Cold vs. warm connections, and congestion-control knobs:** show what connection reuse saves, and compare CUBIC with BBR. Some of these need EC2 workers.
5. **pcap download and a hop view (TCP traceroute).**

## How I used AI

`<Fill in: e.g. Claude Code wrote most code against contracts I specified; I froze the contracts and fixtures first, ran the capture gate before committing to Fargate, and pushed back on X/Y. Transcripts: <link>.>`
