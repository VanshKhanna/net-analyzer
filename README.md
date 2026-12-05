# Net Analyzer

**Prototype:** `<website_url>` (the access code is in the submission email) · **Video:** `<link>` · **AI transcripts:** `<link>` · **Time spent:** ~`<N>` hours

Net Analyzer shows students in their first networking course how one real request crosses every layer. Pick a source and two destinations, one near and one far. It sends a live HTTPS download to each from an isolated cloud container, captures every packet, and shows where the time went at each layer, from the distance the signal travels up to the HTTP response.

Existing tools each cover part of this. Wireshark shows real packets but is built for experts. ThousandEyes measures live traffic from cloud vantage points, but for network operators, as dashboards and alerts. Classroom simulators teach the layers on a modeled network instead of the real internet. Net Analyzer combines all three: live packets, from a vantage point you can't reach from your laptop, explained layer by layer for a beginner. See [Why it's original](#why-its-original).

# Motivation

In 2018 I got to sit next to Doug Terry (of eventual consistency) when he joined AWS DynamoDB to build features like transactions and global tables. He was building a prototype to demo multi-leader global tables on top of DynamoDB. At the same time, many of us were spending hours wrapping our heads around TLA+ to model complicated states, like partition splits, in DynamoDB. He'd joke that he was always at odds with contemporaries like Leslie Lamport on formal verification, and that he trusted prototypes more because the real internet was far from perfect.

He was right. Over the next year we saw outages largely caused by how the theoretical layers interacted with the physical ones. For example:

- An outage in Mexico was caused by cartels digging up fiber cable, assuming it was copper they could sell.
- Multiple Availability Zones in the Narita data center were different floors of the same building because of space constraints in Tokyo.

As the theoretical side of computer science becomes easier to learn, the layers where software meets the real world still leave a lot of room to build intuition, especially for new students. When I looked for tools that explain this intuition, especially the OSI network model, I found tools that either simulated network traffic or showed behavior only at the application layer. Real network requests look very different at each layer, and no single tool showed a full X-ray of the journey. When that information is available, it's in a packet analyzer like Wireshark, which has a steep learning curve and isn't aimed at first-time networking students.

This motivated me to build a network analyzer for college students thinking critically about computer networks for the first time. The idea is to let a user pick any two endpoints, capture the live packets, and analyze the behavior at each layer.

## Why it's original

Each existing tool answers part of the question. None follows one real request across every layer and explains it to a beginner.

| Tool | Live traffic | Every layer, linked | Explains cause and effect | Choose where the request starts |
|---|---|---|---|---|
| **Wireshark, tcpdump** | Yes | Raw packets and expert graphs | No: built for experts | No: your own machine |
| **ThousandEyes** | Yes: synthetic tests from cloud agents | Network path and HTTP timings, no packet-level TCP view | No: built for network operators | Yes: paid cloud agents |
| **Browser DevTools, `curl -w`** | Yes | Application timings only (DNS, connect, TLS, first byte) | No | No: your own machine |
| **Cisco Packet Tracer, other simulators** | No: a modeled network | Yes | Yes: built for teaching | Only within the model |
| **Net Analyzer** | **Yes** | **Yes: physical to application on one timeline** | **Yes: each layer explained from the run's own numbers** | **Yes: any cloud region, each added as one Terraform module** |

The combination is the point. Simulators teach the model but hide how the real internet departs from it, which was Doug Terry's point. Wireshark and ThousandEyes show the real internet, but leave the student to connect a TCP window or a round trip to the time they waited. Net Analyzer makes that connection for them on live data, and puts two runs side by side so the cause shows up in what changes.

## The approach

The lesson is a causal chain. Distance sets a floor on the round-trip time (RTT). DNS and the TCP and TLS handshakes each pay that RTT before the first byte arrives, and a large download pays it again for every round of TCP slow start.

So the core interaction is a **comparison**. Two destinations sit side by side, each measured at a small (50 KB) and a large (10 MiB) size, with the same four layers (physical, network, transport, application) on a shared timeline. A small download is almost all round trips. A large one is limited by how quickly TCP ramps up its sending rate. Students learn by seeing what changes between the two.

## What's non-obvious

- **It's live, not simulated.** Each run is a real request with `tcpdump` running beside it. RTT and delivery rounds are measured from the packets, not estimated.
- **Measured and inferred values are labeled.** Every metric is tagged `measured` or `inferred`. The physical layer is modeled from the great-circle distance and the speed-of-light minimum RTT. The UI says so, and shows the measured RTT as a percentage of that physical limit.
- **The tool is honest about its instrument.** The cloud kernel merges packets (GRO) before capture. Without correction, the capture would show 64 KB "packets" that never crossed the wire. The analyzer detects merged packets, reconstructs segment counts from sequence numbers, and marks those counts as inferred.

# Requirements

1. **Across-layers view:** each request is shown at every layer, so a student can follow cause and effect from distance up to the response time.
2. **Custom endpoints:** users can enter custom source and target endpoints and see the live packet capture for different request sizes.
3. **Isolation:** each request is isolated. Other users must not affect an existing user's results.

# MVP

The goal of the MVP was to set up an architecture that could be easily extended to build the full tool. Accordingly, the MVP was scoped to include:

1. **Live data capture:** users still see results from a live capture instead of simulated or saved data.
2. **Limited endpoints:** custom endpoints require a more thorough security analysis to prevent abuse (see [With more time](#with-more-time)). For the prototype, I limited the options to one source (Oregon), two targets (Virginia, Tokyo) and two response sizes (50 KB, 10 MiB). These combinations still illustrate different behavior at each network layer while keeping the application secure for now.
3. **Gated entry:** recent progress in model development and the general trend in cybersecurity have me more anxious than usual. While the scope of the tool is already heavily constrained, I am further restricting access to a select set of users with reviewer access codes. This is usually my approach to safety and security: when in doubt, constrain access but go ahead with the launch. Finding and fixing vulnerabilities is a long-tail problem and always takes longer than planned.
4. **One comparison at a time:** the final version should let many users run measurements at once. For the prototype, the controller admits one comparison at a time, and a single worker runs its measurements one after another from an SQS queue, so runs never share bandwidth or connection state. Other visitors are told the service is busy until it finishes.

# Architecture

```text
Browser -> CloudFront (access gate + WAF) -> private S3 frontend
                                          -> /api/* -> private ALB -> controller
                                                                      | DynamoDB run state
                                                                      v
                                                                 SQS FIFO + DLQ
                                                                      |
                                                                      v
                                                          Fargate worker in its own VPC
                                                          (tcpdump + request -> analyze)
                                                                      |
                                                             private S3 run artifacts
```

For each run, the worker resolves the target, starts `tcpdump`, makes the request, and stops the capture. It then analyzes the packets into a `RunResult`, checks it against the JSON schema in `contracts/`, and writes it to DynamoDB. The browser polls the controller until the result is ready.

# Trade-offs

## What the MVP cuts from the full design

The full design lets anyone pick any source region and any target URL, with many measurements running at once. The MVP keeps that architecture and its contracts and cuts the scope, so each cut can be undone without changing the API, the worker interface or the data model.

| Full design | MVP | Why | Getting it back |
|---|---|---|---|
| **Endpoints:** any source region, any target URL | Oregon (`us-west-2`) to Virginia and Tokyo, at 50 KB and 10 MiB, using AWS's regional speed-test endpoints | **To show the difference:** one source and two targets at known locations make distance the only thing that changes between the two runs, and the two sizes separate latency-bound from bandwidth-bound downloads. **For security:** a service that sends live requests from cloud machines is easy to misuse. With fixed targets, it can't be pointed at internal or cloud-metadata addresses (SSRF), used as a proxy, or aimed at someone else's site. | A source region is one `worker_region` Terraform module block and a `sources.json` entry. Custom targets need the security work in [With more time](#with-more-time). |
| **Target location:** GeoIP lookup and CDN detection | Locations from the target registry | The preset locations are known, so the speed-of-light model is exact. | Ships with custom targets, so distances stay honest when the target is a CDN edge rather than the origin. |
| **Concurrency:** many workers per region, or a fresh container per run | One warm worker runs one measurement at a time. The controller admits at most 4 runs (queued or running) and returns "queue full" beyond that. The UI submits both destinations for one size together, so two visitors can wait in line at once. | Runs never share bandwidth or CPU, so a slow result is caused by the network, not by another run. A warm worker also avoids a cold start: a fresh container takes tens of seconds. | Raise the worker count and admission capacity, or start a container per run (ECS `RunTask`). |
| **Access:** open site, with a bot challenge on custom-target runs | Open site with per-IP WAF limits (30 run submissions and 300 API requests per minute) and a per-target limit (12 runs per minute to the same host) | With fixed targets, the abuse a bot challenge guards against isn't possible, so rate limits are enough. | Add the bot challenge when custom targets ship. |
| **Demo mode** with sample runs | Removed: every result is a live measurement | One path through the UI, and no confusion between real and modeled data. | The sample runs are still in `contracts/fixtures/`. Without them, there's nothing to see while live runs are paused. |
| **Fresh state per run** | New connection and TLS session per run, but the kernel still caches TCP metrics per destination | Not done yet. A later run to the same target can start with a remembered RTT and slow-start threshold. | One sysctl on the worker task: `net.ipv4.tcp_no_metrics_save=1`. |

## Other decisions

| Decision | Alternative considered | Why | Cost |
|---|---|---|---|
| **Live packet capture** | Pre-recorded measurements on a static site | Real packets are the point: RTT and delivery rounds are measured, not estimated. A static site can only claim the numbers are real. | The riskiest part of the build: capture on Fargate was unproven, and the kernel's packet merging (GRO) had to be corrected. |
| **Capture gate before building on Fargate** (`infra/capture-gate/`) | Build first and find out | Public reports disagreed on whether `tcpdump` works on Fargate. A disposable task tested it first, with EC2 workers as the fallback. | An extra deploy before any product work. |
| **Fargate workers** | Lambda behind a Function URL | Lambda has no raw sockets, so no packet capture, and API Gateway cuts requests off at about 29 seconds. | Fargate has no `NET_ADMIN`: no injected loss or latency, and packet offloads can't be turned off. |
| **One warm worker, runs in series** | A container per run; or a shared worker that separates runs by port | Filtering by port separates each run's packets but not its bandwidth or CPU, so runs would still distort each other. A container per run isolates best but costs a cold start on every click. | No concurrency (see above). |
| **Controller and worker as separate services**, joined by an SQS FIFO queue and DynamoDB | Measure inside the controller | The worker has its own network interface, so web traffic never appears in a capture, and its own VPC with outbound traffic only on port 443. Run state survives restarts, and a dead-letter queue catches failed jobs. | More AWS resources than one process. |
| **Contracts first** (`contracts/`: types, JSON schema, fixtures) | Let the API take shape during development | The UI, controller and worker were built in parallel against frozen types. The UI was built against fixtures before the live API existed. | Changing the schema means updating all three. |
| **Header-only, capped captures** (160 bytes per packet) | Keep full packets | Headers are all the analysis needs, captures stay small, and response content is never stored. | No decrypted HTTP inside the packets. |
| **Measured vs. inferred labels, and GRO correction** | Show the capture as it is | The cloud kernel merges packets before capture. The analyzer rebuilds segment counts from sequence numbers and labels them inferred, as it does the physical layer. | Some counts are reconstructions, not direct observations. |
| **Platform guardrails built anyway** | Leave them for when custom targets ship | CloudFront + WAF rate limits, a private ALB that only CloudFront can reach, a worker VPC with outbound traffic only on port 443, a 50 MB and 30 s cap per run, dead-letter alarms, an optional budget alert, and a `live_runs_enabled` kill switch. | More infrastructure than a prototype strictly needs. |
| **Rule-based explanations** | LLM-written explanations | Each sentence is generated from the run's own numbers, so it can't make up a claim. | Less fluent prose. |

**Known limits:** DNS time comes from the VPC resolver and may be cached. Fargate hosts are shared, so some noise between runs can't be removed. The physical layer uses straight-line distance, not the real fiber path.

# With more time

In priority order. The first three undo the MVP's cuts and complete the full design.

1. **Custom source regions** and a source picker in the UI.
2. **Custom target URLs.** The contracts already accept them, and the API rejects them for now. The verification step already runs for presets in both the controller and the worker: it resolves DNS and rejects non-public addresses (including cloud metadata), and the worker connects only to the IP that was checked, so DNS rebinding can't swap it. Custom targets still need:
   - Only `http` and `https`, on ports 80 and 443.
   - Per-client rate limits and a bot challenge, so the tool can't be aimed at a victim.
   - Streamed and discarded response bodies and headers-only captures, so the tool can't be used as a proxy.
   - GeoIP and CDN detection.
3. **Concurrency:** more workers, or a fresh container per run, so many users can run at once without sharing a network interface.
4. **Repeat runs and variance:** medians and spread instead of a single sample.
5. **Cold vs. warm connections, and congestion control:** show what connection reuse saves, and compare CUBIC with BBR. Some of these need EC2 workers.
6. **pcap download and a hop view (TCP traceroute).**

# How I used AI and time spent

`<Fill in, in your own words. For example: I wrote a full design for the complete tool first (in the git history from 8722b46) and then cut it down to the MVP; Claude Code wrote most of the code against contracts I specified; I ran the capture gate before committing to Fargate; and I pushed back on X and Y.>`

**Time spent:** ~`<N>` hours.
