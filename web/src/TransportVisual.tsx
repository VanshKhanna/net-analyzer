import { useState } from "react";
import type { RunResult } from "../../contracts/types";
import { formatBytes, formatDuration } from "./results";
import type { RunSlot } from "./results";
import { Slot } from "./Slot";

interface TransportVisualProps {
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
}

const slots: readonly RunSlot[] = ["A", "B"];
const decimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

const roundTripOf = (run: RunResult) => run.layers.transport.rtt?.value ?? run.layers.transport.handshake?.value ?? null;
const eventOf = (run: RunResult, kind: string) => run.timeline.find((event) => event.kind === kind);

/* TCP handshake */

const handshakeMessages = [
  { name: "SYN", meaning: "Can we connect?", reply: false },
  { name: "SYN-ACK", meaning: "Yes, I’m ready too.", reply: true },
  { name: "ACK", meaning: "I got your reply.", reply: false },
] as const;

function HandshakeGuide({ runs, labels }: TransportVisualProps) {
  const client = 72;
  const server = 348;
  const firstArrow = 54;
  const rowHeight = 43;

  return (
    <div className="handshake-guide">
      <svg className="handshake-diagram" viewBox="0 0 378 163" role="img" aria-label={
        `${handshakeMessages.map(({ name, meaning, reply }) => `${reply ? "Server to client" : "Client to server"}, ${name}. ${meaning}`).join(" ")} RTT spans the first two messages.`
      }>
        <text className="ladder-end" x={client} y={15} textAnchor="middle">Client</text>
        <text className="ladder-end" x={server} y={15} textAnchor="middle">Server</text>
        <line className="ladder-rail" x1={client} x2={client} y1={23} y2={153} />
        <line className="ladder-rail" x1={server} x2={server} y1={23} y2={153} />
        <path className="handshake-bracket" d={`M${client - 7} ${firstArrow} h-13 v${rowHeight} h13`} />
        <text className="handshake-rtt-label" x={client - 26} y={firstArrow + rowHeight / 2 + 4} textAnchor="end">RTT</text>
        {handshakeMessages.map(({ name, meaning, reply }, index) => {
          const y = firstArrow + index * rowHeight;
          const from = reply ? server : client;
          const to = reply ? client : server;
          const tail = to + (reply ? 7 : -7);
          return (
            <g key={name}>
              <path className="handshake-arrow" d={`M${from} ${y} H${to} M${tail} ${y - 4} L${to} ${y} L${tail} ${y + 4}`} />
              <text className="handshake-message" x={(client + server) / 2} y={y - 9} textAnchor="middle">
                <tspan className="handshake-flag">{name}</tspan>{` · ${meaning}`}
              </text>
            </g>
          );
        })}
      </svg>
      <dl className="handshake-rtts" aria-label="Measured round-trip times">
        {runs.map((run, index) => {
          const rtt = run.layers.transport.rtt;
          return (
            <div key={slots[index]}>
              <dt><Slot slot={slots[index]} /> {labels[index]}</dt>
              <dd>{rtt ? formatDuration(rtt.value) : <span className="unavailable">RTT unavailable</span>}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

// Times in the capture are when the client sent a message or received a reply.
interface Exchange { out: string; back: string; start: number; end: number; tcp: boolean }

function exchangesOf(run: RunResult): Exchange[] {
  const syn = eventOf(run, "SYN");
  const synAck = eventOf(run, "SYNACK");
  if (!syn || !synAck) return [];
  const tls = eventOf(run, "TLSHandshake");
  const wait = eventOf(run, "ResponseWait");
  const first = eventOf(run, "FirstByte");
  return [
    { out: "SYN", back: "SYN-ACK", start: syn.t, end: synAck.t, tcp: true },
    ...(tls?.dur ? [{
      out: "ClientHello", back: "TLS keys agreed", start: tls.t, end: tls.t + tls.dur, tcp: false,
    }] : []),
    ...(wait && first ? [{
      out: "HTTP request", back: "First byte", start: wait.t, end: first.t, tcp: false,
    }] : []),
  ];
}

const ladder = { width: 390, height: 340, client: 56, server: 196, top: 30, bottom: 12 };

function Ladder({ run, slot, timeEnd }: { run: RunResult; slot: RunSlot; timeEnd: number }) {
  const rtt = roundTripOf(run);
  const measuredRtt = run.layers.transport.rtt?.value;
  const exchanges = exchangesOf(run);
  if (!rtt || !exchanges.length) return <p className="unavailable">Handshake timing is unavailable for this run.</p>;

  const y = (t: number) => ladder.top + t / timeEnd * (ladder.height - ladder.top - ladder.bottom);
  const marker = `arrow-${slot}`;
  const dns = eventOf(run, "DNS");
  const start = exchanges[0].start;

  return (
      <svg className={`ladder ladder-${slot.toLowerCase()}`} viewBox={`0 0 ${ladder.width} ${ladder.height}`} role="img" aria-label={
        `Run ${slot} message sequence. ${exchanges.map(({ out, back, start, end }) =>
          `${out} sent at ${formatDuration(start)}, ${back} received at ${formatDuration(end)}`).join(". ")}.`
      }>
        <defs>
          {(["tcp", "upper"] as const).map((kind) => (
            <marker key={kind} id={`${marker}-${kind}`} className={`ladder-head-${kind}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" />
            </marker>
          ))}
        </defs>
        <text className="ladder-end" x={ladder.client} y={14} textAnchor="middle">Client</text>
        <text className="ladder-end" x={ladder.server} y={14} textAnchor="middle">Server</text>
        <line className="ladder-rail" x1={ladder.client} x2={ladder.client} y1={ladder.top - 8} y2={ladder.height - 4} />
        <line className="ladder-rail" x1={ladder.server} x2={ladder.server} y1={ladder.top - 8} y2={ladder.height - 4} />
        {dns?.dur !== undefined && (
          <g>
            <line className="ladder-local" x1={ladder.client} x2={ladder.client} y1={y(dns.t)} y2={Math.max(y(dns.t + dns.dur), y(dns.t) + 3)} />
            <text className="ladder-note" x={ladder.client + 8} y={y(dns.t) - 3}>DNS lookup</text>
          </g>
        )}
        {exchanges.map(({ out, back, start, end, tcp }) => {
          const kind = tcp ? "tcp" : "upper";
          // The capture sits at the client, so server-side times are placed half a round trip away.
          const half = Math.min(rtt, end - start) / 2;
          const trips = measuredRtt ? (end - start) / measuredRtt : null;
          // Labels sit beside the server rail between the two arrows.
          const turn = y((start + end) / 2);
          return (
            <g key={out} className={`ladder-${kind}`}>
              <line x1={ladder.client} y1={y(start)} x2={ladder.server - 2} y2={y(start + half)} markerEnd={`url(#${marker}-${kind})`} />
              <text className="ladder-label" x={ladder.server + 10} y={turn - 3}>{out}</text>
              {end - start - 2 * half > rtt / 4 && (
                <line className="ladder-busy" x1={ladder.server} x2={ladder.server} y1={y(start + half)} y2={y(end - half)} />
              )}
              <line x1={ladder.server} y1={y(end - half)} x2={ladder.client + 2} y2={y(end)} markerEnd={`url(#${marker}-${kind})`} />
              <text className="ladder-reply" x={ladder.server + 10} y={turn + 12}>
                ↩ {back}{trips !== null && ` · ${decimal.format(trips)} RTT`}
              </text>
              <text className="ladder-time" x={ladder.client - 8} y={y(end) + 4} textAnchor="end">{formatDuration(Math.round(end))}</text>
            </g>
          );
        })}
        <text className="ladder-time" x={ladder.client - 8} y={y(start) + 4} textAnchor="end">{formatDuration(Math.round(start))}</text>
      </svg>
  );
}

/* Acknowledged bytes */

interface Round { number: number; t: number; bytes: number; total: number }
interface Delivery { rounds: Round[]; intervalMs: number; responseAt: number | null }

function deliveryOf(run: RunResult): Delivery {
  const intervalMs = roundTripOf(run) ?? 0;
  const responseTime = eventOf(run, "FirstByte")?.t;
  // Each stored sample is cumulative. Its difference is the newly acknowledged data in that interval.
  const rounds = run.layers.transport.rounds.map((round, index, rounds) => ({
    number: round.index + 1,
    t: round.t,
    bytes: round.bytesDelivered - (rounds[index - 1]?.bytesDelivered ?? 0),
    total: round.bytesDelivered,
  }));
  const first = rounds[0];
  // The first bar spans positions 0 to 1. A response can start partway through an interval.
  const responseAt = first && intervalMs > 0 && responseTime !== undefined
    ? first.number - 1 + (responseTime - first.t) / intervalMs
    : null;
  return { rounds, intervalMs, responseAt };
}

function compactBytes(bytes: number) {
  if (bytes >= 1_000_000) return `${decimal.format(bytes / 1_000_000)}M`;
  if (bytes === 0) return "0";
  return bytes >= 1_000 ? `${Math.round(bytes / 1_000)}K` : "<1K";
}

const bars = { width: 380, height: 191, left: 6, top: 36, bottom: 24, shown: 10 };

function DeliveryBars({ delivery, slot, bytesEnd, columns }: { delivery: Delivery; slot: RunSlot; bytesEnd: number; columns: number }) {
  const { rounds, responseAt } = delivery;
  const shown = rounds.filter((round) => round.number <= columns);
  const step = (bars.width - 2 * bars.left) / columns;
  const plotHeight = bars.height - bars.top - bars.bottom;
  const baseline = bars.top + plotHeight;
  const responseX = responseAt !== null && responseAt >= 0 && responseAt <= columns
    ? bars.left + step * responseAt
    : null;

  return (
    <>
      <svg className={`rounds-chart rounds-${slot.toLowerCase()}`} viewBox={`0 0 ${bars.width} ${bars.height}`} role="img" aria-label={
        `Run ${slot}. Bytes acknowledged in intervals 1 through ${columns}. ${shown.map((round) =>
          `Interval ${round.number}, ${formatBytes(round.bytes)}`).join(". ")}.
        ${responseAt !== null && responseX !== null ? ` HTTP response starts in interval ${Math.floor(responseAt) + 1}.` : ""}`
      }>
        <line className="chart-grid" x1={bars.left} x2={bars.width - bars.left} y1={baseline} y2={baseline} />
        {shown.map((round) => {
          const height = round.bytes / bytesEnd * plotHeight;
          const centre = bars.left + step * (round.number - .5);
          const beforeResponse = responseAt !== null && round.number <= responseAt;
          return (
            <g key={round.number}>
              <rect className={beforeResponse ? "round-bar round-early" : "round-bar"} x={centre - step * .36} width={step * .72} y={baseline - height} height={height} rx={2}>
                <title>{`Interval ${round.number} · ${formatBytes(round.bytes)} acknowledged · ${formatBytes(round.total)} so far`}</title>
              </rect>
              <text className="round-value" x={centre} y={baseline - height - 5} textAnchor="middle">{compactBytes(round.bytes)}</text>
            </g>
          );
        })}
        {Array.from({ length: columns }, (_, index) => (
          <text key={index} className="chart-tick" x={bars.left + step * (index + .5)} y={baseline + 15} textAnchor="middle">{index + 1}</text>
        ))}
        {responseX !== null && (
          <g className="round-response" pointerEvents="none">
            <line x1={responseX} x2={responseX} y1={22} y2={baseline} />
            <text x={Math.min(bars.width - 68, Math.max(68, responseX))} y={14} textAnchor="middle">HTTP response begins</text>
          </g>
        )}
      </svg>
      {responseAt !== null && responseX === null && (
        <p className="visual-facts">The HTTP response starts {responseAt < 0 ? "before" : "after"} the intervals shown.</p>
      )}
    </>
  );
}

/* Whole download */

const chart = { width: 680, height: 240, left: 66, right: 118, top: 14, bottom: 34 };
type Axis = "time" | "rounds";

function axisTicks(max: number) {
  const limit = Math.max(1, max);
  const rough = limit / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((factor) => magnitude * factor >= rough) ?? 10) * magnitude;
  return Array.from({ length: Math.ceil(limit / step) + 1 }, (_, index) => index * step);
}

function Progress({ series, axis }: { series: Delivery[]; axis: Axis }) {
  const position = (delivery: Delivery, round: Round) => {
    if (axis === "rounds") return round.number;
    const first = delivery.rounds[0];
    // The capture records interval starts. Plot cumulative data at each interval's end, relative to the first interval.
    return round.t - first.t + first.number * delivery.intervalMs;
  };
  const ends = series.map(({ rounds }) => rounds.at(-1));
  const xTicks = axisTicks(Math.max(...ends.map((round, index) => round ? position(series[index], round) : 0)));
  const yTicks = axisTicks(Math.max(...ends.map((round) => round?.total ?? 0)));
  const xEnd = xTicks[xTicks.length - 1];
  const yEnd = yTicks[yTicks.length - 1];
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const x = (value: number) => chart.left + value / xEnd * plotWidth;
  const y = (bytes: number) => chart.top + plotHeight - bytes / yEnd * plotHeight;
  const finish = (delivery: Delivery, round: Round) => axis === "time"
    ? formatDuration(Math.round(position(delivery, round)))
    : `${whole.format(round.number)} intervals`;

  return (
    <svg className="progress-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={
      `Cumulative bytes acknowledged by ${axis === "time" ? "elapsed time" : "round-trip interval"}. ${series.map((delivery, index) => {
        const end = ends[index];
        return end ? `Run ${slots[index]} acknowledged ${formatBytes(end.total)} by ${finish(delivery, end)}` : `Run ${slots[index]} has no acknowledgment intervals`;
      }).join(". ")}.`
    }>
      {yTicks.map((tick) => (
        <g key={tick}>
          <line className="chart-grid" x1={chart.left} x2={chart.left + plotWidth} y1={y(tick)} y2={y(tick)} />
          <text className="chart-tick" x={chart.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">{formatBytes(tick)}</text>
        </g>
      ))}
      {xTicks.map((tick) => (
        <text key={tick} className="chart-tick" x={x(tick)} y={chart.height - 10} textAnchor="middle">
          {axis === "time" ? formatDuration(tick) : whole.format(tick)}
        </text>
      ))}
      {series.map((delivery, index) => {
        const end = ends[index];
        if (!end) return null;
        const slot = slots[index].toLowerCase();
        const points = [`${x(0)},${y(0)}`, ...delivery.rounds.map((round) => `${x(position(delivery, round))},${y(round.total)}`)];
        // Keep the two end labels apart when both runs finish close together.
        const labelY = y(end.total) + (index === 0 ? -8 : 16);
        return (
          <g key={slot}>
            <polyline className={`flight-line line-${slot}`} points={points.join(" ")} />
            <circle className={`flight-marker line-${slot}`} cx={x(position(delivery, end))} cy={y(end.total)} r={4} />
            <text className="flight-label" x={x(position(delivery, end)) + 9} y={labelY}>{slots[index]} · {finish(delivery, end)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function TransportVisual({ runs, labels }: TransportVisualProps) {
  const [axis, setAxis] = useState<Axis>("time");
  const series = runs.map(deliveryOf);
  const lastInterval = Math.max(...series.map(({ rounds }) => rounds.at(-1)?.number ?? 0));
  const columns = Math.min(bars.shown, lastInterval);
  const bytesEnd = Math.max(1, ...series.flatMap(({ rounds }) =>
    rounds.filter((round) => round.number <= columns).map((round) => round.bytes),
  ));
  const timeEnd = Math.max(1, ...runs.flatMap((run) => exchangesOf(run).map(({ end }) => end))) * 1.04;
  const heading = (index: number) => <div className="visual-row-label"><Slot slot={slots[index]} /> {labels[index]}</div>;

  return (
    <div className="transport">
      <section>
        <h3>How TCP opens a connection</h3>
        <p className="visual-facts">
          TCP starts a connection between two applications with three messages. The <strong>round-trip time (RTT)</strong>{" "}
          is the time from the client sending SYN to receiving SYN-ACK.
        </p>
        <HandshakeGuide runs={runs} labels={labels} />
        <details className="capture-timing">
          <summary>See captured timing through the first response byte</summary>
          <p className="visual-facts">Time runs downward on a shared scale. Server positions are estimated from the timing at the client.</p>
          <div className="visual-rows">
            {runs.map((run, index) => (
              <div key={slots[index]}>
                {heading(index)}
                <Ladder run={run} slot={slots[index]} timeEnd={timeEnd} />
              </div>
            ))}
          </div>
        </details>
      </section>

      <section>
        <h3>How TCP delivers bytes in order</h3>
        <p className="visual-facts">
          TCP numbers the bytes it sends. An acknowledgment (ACK) tells the sender how far the receiver got in that sequence.
          TCP can resend bytes that go missing.
        </p>
        <p className="visual-facts">
          The sender starts with a limit on how many bytes can be on the way at once.
          During <strong>slow start</strong>, it can raise that limit as ACKs arrive.
        </p>
        {columns > 0 ? (
          <>
            <h4>Bytes acknowledged per round-trip interval</h4>
            <p className="visual-facts">
              Each bar counts the bytes the client acknowledged in an interval one RTT long. Early bytes can include TLS setup.
            </p>
            <div className="visual-rows">
              {series.map((delivery, index) => (
                <div key={slots[index]}>
                  {heading(index)}
                  {delivery.rounds.length
                    ? <DeliveryBars delivery={delivery} slot={slots[index]} bytesEnd={bytesEnd} columns={columns} />
                    : <p className="unavailable">Acknowledgment intervals are unavailable for this run.</p>}
                </div>
              ))}
            </div>
          </>
        ) : <p className="visual-facts">Acknowledgment intervals are unavailable for these runs.</p>}
      </section>

      {lastInterval > 1 && <section>
        <div className="visual-heading">
          <h3>How does the round-trip time affect the download?</h3>
          <div className="sizes" role="group" aria-label="Horizontal axis">
            <button type="button" aria-pressed={axis === "time"} onClick={() => setAxis("time")}>By time</button>
            <button type="button" aria-pressed={axis === "rounds"} onClick={() => setAxis("rounds")}>By round trip</button>
          </div>
        </div>
        <p className="visual-facts">The curves show total TCP bytes acknowledged. Elapsed time starts with the first interval.</p>
        <Progress series={series} axis={axis} />
        <ul className="visual-legend" aria-label="Runs">
          {labels.map((label, index) => (
            <li key={slots[index]}><span className={`legend-line line-${slots[index].toLowerCase()}`} aria-hidden="true" /> {label}</li>
          ))}
        </ul>
        {series.every(({ rounds }) => rounds.length > 0) && (
          <p className="visual-facts">
            Switch between <strong>By time</strong> and <strong>By round trip</strong>.
            If one run takes longer, are its intervals longer, does it take more of them, or both?
          </p>
        )}
      </section>}
    </div>
  );
}
