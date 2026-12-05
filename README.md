# Net Analyzer

**Prototype:** `<website_url>` (the access code is in the submission email) · **Video:** `<link>` · **AI transcripts:** `<link>` · **Time spent:** about 4–5 hours total (including creating artifacts)

Net Analyzer shows students in their first networking course how one real request crosses every layer. Pick a source and two destinations, one near and one far. It sends a live HTTPS download to each from an isolated cloud container, captures every packet, and shows where the time went at each layer, from the distance the signal travels up to the HTTP response.

Existing tools each cover part of this. Wireshark shows real packets but is built for experts. ThousandEyes measures live traffic from cloud vantage points, but for network operators, as dashboards and alerts. Classroom simulators teach the layers on a modeled network instead of the real internet. Net Analyzer combines all three: live packets, from a vantage point you can't reach from your laptop, explained layer by layer for a beginner. See [Why it's original](#why-its-original).

# Motivation

In 2018 I got to sit next to Doug Terry, known for his work on eventual consistency, after he joined Amazon DynamoDB to work on features like transactions and global tables. He was building a prototype to demo multi-leader global tables. At the same time, many of us were spending hours learning TLA+ to model tricky states such as partition splits. He'd joke that, unlike contemporaries such as Leslie Lamport, he trusted prototypes more than formal verification, because the real internet is far from perfect.

He was right. In my 5 years at AWS, several outages came from the physical world breaking the assumptions of the layers above it:

- In Mexico, cartels dug up fiber-optic cable, thinking it was copper they could sell.
- In Tokyo, space was so tight that multiple Availability Zones in the Narita data center were on different floors of the same building.

Not every surprise was physical. The well-known 2017 Amazon S3 outage started with a single mistyped command ([source](https://phys.org/news/2017-03-fat-finger-typo-amazon-big.html)). Real systems fail in ways their models leave out.

The theory of computer science keeps getting easier to learn, but intuition for where software meets the physical world still mostly comes from experience, and students rarely get the chance to build it. When I looked for tools that teach the OSI model on real traffic, I found simulators, tools that only time the application layer, and packet analyzers like Wireshark, which show everything but are built for experts. None followed one real request through every layer for a beginner.

So I built Net Analyzer for students taking their first networking course: pick two endpoints, capture a live request to each, and see what happens at every layer.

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

# User journey and requirements

**User journey:** a computer science student who is new to the OSI layers picks where a request starts and two places it goes. The tool runs a live request to each and shows, side by side, exactly what happened at each layer. In the full version the source and targets can be any region and any URL; the MVP offers fixed presets (see [MVP](#mvp)).

The full version has three requirements:

1. **Across-layers view:** each request is shown at every layer, so a student can follow cause and effect from distance up to the response time.
2. **Custom endpoints:** users can enter custom source and target endpoints and see the live packet capture for different request sizes.
3. **Isolation:** each request is isolated. Other users must not affect an existing user's results.

# MVP

The goal of the MVP was to set up an architecture that could be easily extended to build the full tool described in [User journey and requirements](#user-journey-and-requirements). Accordingly, the MVP was scoped down to include:

1. **Live data capture:** users still see results from a live capture instead of simulated or saved data.
2. **Limited endpoints:** custom endpoints require a more thorough security analysis to prevent abuse. For the prototype, I limited the options to one source (Oregon), two targets (Virginia, Tokyo) and two response sizes (50 KB, 10 MiB). These combinations still illustrate different behavior at each network layer while keeping the application secure for now.
3. **Gated entry:** recent progress in model development and the general trend in cybersecurity have me more anxious than usual. While the scope of the tool is already heavily constrained, I am further restricting access to a select set of users with reviewer access codes. This is usually my approach to safety and security: when in doubt, constrain access but go ahead with the launch. Finding and fixing vulnerabilities is a long-tail problem and always takes longer than planned.
4. **One measurement at a time:** the final version should let many users run measurements at once. For the prototype, a single worker runs measurements one after another from an SQS queue, so runs never share bandwidth or CPU. The controller admits up to 4 runs (one comparison's worth) and tells further visitors the queue is full until a run finishes.

# Architecture

The frontend (`web/`) is a TypeScript and React app, served as static files through CloudFront. The backend is Python: a controller (`controller/`) that serves the API and admits runs, and a worker (`worker/`) on Fargate that captures and analyzes each request with `tcpdump`, `pycurl` and `dpkt`. The two sides meet only at the API and job types in [`contracts/`](contracts/). The infrastructure is Terraform (`infra/`).

- **Run it locally:** [`worker/README.md`](worker/README.md) runs a full live comparison on your machine with Docker and the Vite dev server.
- **Deploy it:** [`infra/site/README.md`](infra/site/README.md) covers the AWS stack, reviewer codes and checking the live site.

# Trade-offs

Each row names the option I didn't take and what the choice cost. How the MVP extends to the full design is covered in [With more time](#with-more-time).

## What gets measured

| Decision | Alternative | Why | Cost |
|---|---|---|---|
| **Live packet capture** | Pre-recorded measurements on a static site | Real packets are the point. RTT and delivery rounds are measured from the capture, not estimated, and a student can't wave them away as a model. | The riskiest part of the build: capture on Fargate was unproven. |
| **AWS Fargate workers** | Lambda behind a Function URL | Lambda has no raw sockets, so no packet capture, and API Gateway cuts requests off at about 29 seconds. | AWS Fargate comes with a lot more infra than is necessary for such a simple prototype. |
| **Header-only, capped captures** (160 bytes per packet) | Keep full packets | Headers are all the analysis needs, captures stay small, and response content is never stored. | No decrypted HTTP inside the packets. |
| **Four layers: physical, network, transport, application** | Seven OSI cards | Real requests run on TCP/IP. Sessions and presentation have no layer of their own (the TCP connection and TLS do that work), so seven cards would show three that are empty or invented. | Students have to map four cards onto the seven layers they learned: the data link layer sits in the network card, and TLS in the application card. |

## Isolation

| Decision | Alternative | Why | Cost |
|---|---|---|---|
| **One warm worker, runs one at a time** | A container per run; or a shared worker that separates runs by port | A student has to be able to trust that a slow result was caused by the network. Filtering by port separates each run's packets but not its bandwidth or CPU. A container per run isolates best but cannot be scoped under the 2 hr limit. | Almost 0 real concurrency. |
| **Controller and worker as separate services**, joined by an SQS FIFO queue and DynamoDB | Measure inside the controller | The worker has its own network interface, so web traffic never appears in a capture, and its own VPC with outbound traffic only on port 443. Run state survives restarts, and a dead-letter queue catches failed jobs. This can be more easily extneded to support multiple parallel containerized runs. | More resources than necessary for a prototype. |

## Scope and safety

| Decision | Alternative | Why | Cost |
|---|---|---|---|
| **Fixed source and targets:** Oregon to Virginia and Tokyo | Any source region, any URL | **Teaching:** distance is the only thing that changes between the two runs. **Security:** the tool can't be pointed at internal or cloud-metadata addresses (SSRF), used as a proxy, or aimed at someone else's site. | Scoped to meet the 2 hr time limit. |
| **AWS's regional speed-test endpoints as targets** | My own storage bucket or server in each region | Known regions, served directly from the region with no CDN to hide the distance, and nothing to deploy or maintain. | They're run by AWS for another purpose. If they change or go down during the review, live runs fail. |
| **Two sizes: 50 KB and 10 MiB** | One size, or a range of sizes | The small download is almost all round trips. The large one runs long enough for TCP's ramp-up to show in the capture. | Every comparison is four downloads, so a student waits longer for the full result. |
| **Reviewer codes checked at the edge** | An open site with a bot challenge | A small, known audience is the safest way to launch. A CloudFront Function checks every request against code digests, so requests without a code never reach the API. Codes are issued and revoked with `infra/site/demo_token.py` (require AWS account access). | Only those with the access code can use the tool for now. |
| **Adding Platform Guardrails** | Spend the time on the learning experience and add guardrails with custom targets | This is the base the full product needs. The goal was the create a product backend that can be extended and iterated on. | Time that didn't go into the UI and explanations, against a 1–2 hour target. |
| **No demo mode w/ Sample Data** | Sample runs as a labeled fallback when live runs are unavailable | One path through the UI, and no doubt about whether a result is real. Also removed to keep scope of testing before submission small and ensure a higher quality bar. | A bet on uptime: if live runs are paused or an endpoint is down, a reviewer sees nothing. |

# With more time

In priority order. Item 0 comes first; items 1–3 undo the MVP's cuts and complete the full design.

0. **Design and UX iteration.** I built a thorough backend first to collect as much data per run as possible, planning to iterate on the UX next. The UX still needs polish and more rounds of iteration.
1. **Custom source regions** and a source picker in the UI.
2. **Custom target URLs.** The contracts already accept them, and the API rejects them for now.
3. **Concurrency:** more workers, or a fresh container per run, so many users can run at once without sharing a network interface.
4. **Repeat runs and variance:** medians and spread instead of a single sample.
5. **Cold vs. warm connections, and congestion control:** show what connection reuse saves, and compare CUBIC with BBR. Some of these need EC2 workers.
6. **pcap download and a hop view (TCP traceroute).** A pcap download opens in Wireshark, bridging students to the tool they'll use next. A hop view shows each router and its RTT, which makes the network layer concrete: the TTL counting down, a path that isn't a straight line, and where distance turns into delay (often the ocean crossing).
7. **A simpler, cheaper platform on EC2.** EC2 costs less than Fargate for always-on work and has fewer restrictions. A network namespace per run would isolate TCP state but not the network card's bandwidth, so keep one run per instance or plenty of bandwidth headroom. The cost: patching and replacing instances myself.
8. **Deeper code review.** Agents wrote most of the code against the contracts. Next is a line-by-line review, starting where a bug costs the most: target checks and IP pinning (`worker/verify.py`), the reviewer-code gate (`infra/site/demo_gate.js`), admission and rate limits (`worker/cloud_runs.py`), and segment reconstruction in the analyzer (`worker/analyze.py`, `worker/packets.py`).
9. **Monitoring, security and operations.** The queue-age and dead-letter alarms exist but notify no one; route them to email or a pager. Add a scheduled test run that catches a broken speed-test endpoint before a student does, and a dashboard of run success rate and duration. For security, add WAF logging, dependency scanning and an outside review before custom targets ship. For operations, move Terraform state from a local file to S3 with locking, and deploy from CI instead of a laptop.

# How I used AI and time spent

**Time spent:** about 4–5 hours of active work including documentation, across 2 core sessions, not counting breaks:

- **Ideation and research:** about 1 hour.
- **Documentation/Cleanup:** about 1–2 hours.
- **Core build:** 2–3 hours, spread across several sessions (see the commit history).

**How I used AI:**

1. **Think first, then design with one chat.** I spent a few days letting the idea sit in the back of my mind and doing some research. Once I had a general idea, I started a single Claude chat to plan it and write a design, [`DESIGN.md`](DESIGN.md), meant only for coding agents to work from. In that chat I scoped the design down aggressively to the core MVP.
2. **Contracts first, so the work could split.** Before any code, I froze the interface between the parts in [`contracts/`](contracts/): TypeScript types for the API and the controller-to-worker job, a JSON schema that every run result is validated against, registries of sources and targets, and hand-written sample runs. With those fixed, the build split into four tracks that didn't depend on each other:
   - **Platform:** the controller's API, admission and run store (`controller/`).
   - **UX:** the comparison UI, built against the sample runs before the live API existed (`web/`).
   - **Measurement:** the capture gate, packet capture and analysis (`infra/capture-gate/`, `worker/`).
   - **Infrastructure:** Terraform for the CloudFront edge, WAF and reviewer-code gate, the private ALB, the ECS services, the SQS queue, the DynamoDB table and the buckets, plus the regional worker module that adds a source region (`infra/site/`, `infra/modules/worker_region/`).
3. **A local working copy first.** Before deploying to AWS, I had a local Docker version: the worker image (Python, `pycurl` and `tcpdump`) captures a live request on a laptop and replays the analysis with networking turned off, and a local controller serves the same API to the Vite dev server ([`worker/README.md`](worker/README.md)). Agents could run a full comparison end to end and check each result against the schema in seconds, so they iterated toward a goal locally instead of waiting on cloud deploys. The cloud stack came after, once the local loop worked.
4. **Parallel worktrees.** I use my worktree manager, [wtui](https://github.com/VanshKhanna/wtui), to create a git worktree per task and run agents in them at the same time (branches such as `vansh/controller`, `vansh/backend-implementation`, `vansh/ux-implementation` and `vansh/security-analysis`). Once the design was ready, I'd start tasks, work on something else, run personal chores, and come back to review. Running tasks in parallel is what kept the build around ~2 hours of hands-on time.
5. **A different model for each job.** I used Codex to write code, because I know it from previous jobs and already had a paid plan. I used Claude for design and polish (see the UX pull requests), because it's generally much better at both.
