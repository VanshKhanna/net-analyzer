import { useState } from "react";
import type { Metric, RunResult } from "../../contracts/types";
import { formatBytes, formatDuration, formatMetric } from "./results";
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

/* Handshake ladder */

// One message out and, usually, its reply. Times are when the client sent and received them.
interface Exchange { out: string; back?: string; start: number; end?: number; tcp: boolean }

function exchangesOf(run: RunResult, rtt: number): Exchange[] {
  const syn = eventOf(run, "SYN");
  const synAck = eventOf(run, "SYNACK");
  if (!syn || !synAck) return [];
  const tls = eventOf(run, "TLSHandshake");
  const wait = eventOf(run, "ResponseWait");
  const first = eventOf(run, "FirstByte");
  // The client's ACK usually leaves in the same instant as its next message, so one arrow carries both.
  const next = tls ?? wait;
  const ackRidesAlong = next !== undefined && next.t - synAck.t < rtt / 4;
  const withAck = (label: string, event: { t: number }) => ackRidesAlong && event === next ? `ACK + ${label}` : label;

  return [
    { out: "SYN", back: "SYN-ACK", start: syn.t, end: synAck.t, tcp: true },
    ...(ackRidesAlong ? [] : [{ out: "ACK", start: synAck.t, tcp: true }]),
    ...(tls?.dur ? [{
      out: withAck("ClientHello", tls), back: "TLS keys agreed", start: tls.t, end: tls.t + tls.dur, tcp: false,
    }] : []),
    ...(wait && first ? [{
      out: withAck("HTTP request", wait), back: "First byte", start: wait.t, end: first.t, tcp: false,
    }] : []),
  ];
}

const ladder = { width: 390, height: 340, client: 56, server: 196, top: 30, bottom: 12 };

function Ladder({ run, slot, timeEnd }: { run: RunResult; slot: RunSlot; timeEnd: number }) {
  const rtt = roundTripOf(run);
  const exchanges = rtt ? exchangesOf(run, rtt) : [];
  if (!rtt || !exchanges.length) return <p className="unavailable">The handshake packets were not captured.</p>;

  const y = (t: number) => ladder.top + t / timeEnd * (ladder.height - ladder.top - ladder.bottom);
  const marker = `arrow-${slot}`;
  const dns = eventOf(run, "DNS");
  const start = exchanges[0].start;
  const last = exchanges[exchanges.length - 1];
  const end = last.end ?? last.start;

  return (
    <>
      <svg className={`ladder ladder-${slot.toLowerCase()}`} viewBox={`0 0 ${ladder.width} ${ladder.height}`} role="img" aria-label={
        `Run ${slot} message sequence. ${exchanges.map(({ out, back, start, end }) =>
          `${out} sent at ${formatDuration(start)}${back && end !== undefined ? `, ${back} received at ${formatDuration(end)}` : ""}`).join(". ")}.`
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
          const half = Math.min(rtt / 2, end === undefined ? rtt / 2 : (end - start) / 2);
          const trips = end === undefined ? null : (end - start) / rtt;
          // Labels sit beside the server rail, level with the moment the server replied.
          const turn = end === undefined ? y(start + half) : (y(start + half) + y(end - half)) / 2;
          return (
            <g key={out} className={`ladder-${kind}`}>
              <line x1={ladder.client} y1={y(start)} x2={ladder.server - 2} y2={y(start + half)} markerEnd={`url(#${marker}-${kind})`} />
              <text className="ladder-label" x={ladder.server + 10} y={back ? turn - 3 : turn + 4}>{out}</text>
              {back && end !== undefined && (
                <>
                  {end - start - 2 * half > rtt / 4 && (
                    <line className="ladder-busy" x1={ladder.server} x2={ladder.server} y1={y(start + half)} y2={y(end - half)} />
                  )}
                  <line x1={ladder.server} y1={y(end - half)} x2={ladder.client + 2} y2={y(end)} markerEnd={`url(#${marker}-${kind})`} />
                  <text className="ladder-reply" x={ladder.server + 10} y={turn + 12}>
                    ↩ {back}{trips !== null && ` · ${decimal.format(trips)} RTT`}
                  </text>
                  <text className="ladder-time" x={ladder.client - 8} y={y(end) + 4} textAnchor="end">{formatDuration(Math.round(end))}</text>
                </>
              )}
            </g>
          );
        })}
        <text className="ladder-time" x={ladder.client - 8} y={y(start) + 4} textAnchor="end">{formatDuration(Math.round(start))}</text>
      </svg>
      <p className="visual-facts">
        <strong>{decimal.format((end - start) / rtt)} round trips</strong> of {formatDuration(Math.round(rtt))} from
        the SYN to the first byte, before any of the download arrives.
      </p>
    </>
  );
}

/* Slow start */

interface Round { number: number; t: number; bytes: number; total: number; beforeResponse: boolean }

// `bytesDelivered` is cumulative, so one round's delivery is the step from the round before it.
function roundsOf(run: RunResult): Round[] {
  const rtt = roundTripOf(run) ?? 0;
  const firstByte = eventOf(run, "FirstByte")?.t ?? 0;
  return run.layers.transport.rounds.map((round, index, rounds) => ({
    number: round.index + 1,
    t: round.t,
    bytes: round.bytesDelivered - (rounds[index - 1]?.bytesDelivered ?? 0),
    total: round.bytesDelivered,
    beforeResponse: round.t + rtt <= firstByte + 2,
  }));
}

function compactBytes(bytes: number) {
  if (bytes >= 1_000_000) return `${decimal.format(bytes / 1_000_000)}M`;
  return bytes >= 1_000 ? `${Math.round(bytes / 1_000)}K` : "<1K";
}

// How many times in a row, from the first round, the delivery at least roughly doubled.
function doublings(rounds: Round[]) {
  let count = 0;
  while (count + 1 < rounds.length && rounds[count].bytes > 0 && rounds[count + 1].bytes / rounds[count].bytes >= 1.6) count += 1;
  return count;
}

const bars = { width: 340, height: 200, left: 6, top: 22, bottom: 44, shown: 10 };

function SlowStart({ rounds, slot, bytesEnd, columns }: { rounds: Round[]; slot: RunSlot; bytesEnd: number; columns: number }) {
  const shown = rounds.slice(0, columns);
  const step = (bars.width - 2 * bars.left) / columns;
  const plotHeight = bars.height - bars.top - bars.bottom;
  const baseline = bars.top + plotHeight;
  const doubled = doublings(shown);

  return (
    <>
      <svg className={`rounds-chart rounds-${slot.toLowerCase()}`} viewBox={`0 0 ${bars.width} ${bars.height}`} role="img" aria-label={
        `Run ${slot}, data delivered in each of the first ${shown.length} round trips: ${shown.map((round) => formatBytes(round.bytes)).join(", ")}.`
      }>
        <line className="chart-grid" x1={bars.left} x2={bars.width - bars.left} y1={baseline} y2={baseline} />
        {shown.map((round, index) => {
          const height = Math.max(2, round.bytes / bytesEnd * plotHeight);
          const centre = bars.left + step * (index + .5);
          const previous = shown[index - 1];
          return (
            <g key={round.number}>
              <rect className={round.beforeResponse ? "round-bar round-early" : "round-bar"} x={centre - step * .36} width={step * .72} y={baseline - height} height={height} rx={2}>
                <title>{`Round trip ${round.number} at ${formatDuration(Math.round(round.t))}\n${formatBytes(round.bytes)} delivered · ${formatBytes(round.total)} so far`}</title>
              </rect>
              <text className="round-value" x={centre} y={baseline - height - 5} textAnchor="middle">{compactBytes(round.bytes)}</text>
              <text className="chart-tick" x={centre} y={baseline + 15} textAnchor="middle">{round.number}</text>
              {previous && previous.bytes > 0 && (
                <text className={doubled >= 2 && index <= doubled ? "round-growth round-doubled" : "round-growth"} x={centre} y={baseline + 32} textAnchor="middle">
                  ×{decimal.format(round.bytes / previous.bytes)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <p className="visual-facts">
        {doubled >= 2 ? <>
          <strong>Roughly doubled {doubled} times in a row</strong>, from {formatBytes(shown[0].bytes)} to {formatBytes(shown[doubled].bytes)} per
          round trip. That is slow start.
          {shown.length > doubled + 1 && " Then the doubling stopped: the sender had met a limit, such as a lost packet or the capacity of the path."}
        </> : "This capture shows no clear run of doubling."}
      </p>
    </>
  );
}

/* Whole download */

const chart = { width: 680, height: 240, left: 66, right: 118, top: 14, bottom: 34 };
type Axis = "time" | "rounds";

function axisTicks(max: number) {
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((factor) => magnitude * factor >= rough) ?? 10) * magnitude;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step);
}

function Progress({ series, axis }: { series: Round[][]; axis: Axis }) {
  const position = (round: Round) => axis === "time" ? round.t : round.number;
  const ends = series.map((rounds) => rounds[rounds.length - 1]);
  const xTicks = axisTicks(Math.max(...ends.map((round) => round ? position(round) : 0)));
  const yTicks = axisTicks(Math.max(...ends.map((round) => round?.total ?? 0)));
  const xEnd = xTicks[xTicks.length - 1];
  const yEnd = yTicks[yTicks.length - 1];
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const x = (value: number) => chart.left + value / xEnd * plotWidth;
  const y = (bytes: number) => chart.top + plotHeight - bytes / yEnd * plotHeight;
  const finish = (round: Round) => axis === "time" ? formatDuration(Math.round(round.t)) : `${whole.format(round.number)} round trips`;

  return (
    <svg className="progress-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={
      `Data delivered so far against ${axis === "time" ? "time" : "round trips"}. ${series.map((rounds, index) => {
        const end = rounds[rounds.length - 1];
        return end ? `Run ${slots[index]} delivered ${formatBytes(end.total)} by ${finish(end)}` : `Run ${slots[index]} has no rounds`;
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
      {series.map((rounds, index) => {
        const end = rounds[rounds.length - 1];
        if (!end) return null;
        const slot = slots[index].toLowerCase();
        // Each round's total is reached by the end of that round, so the line starts from zero at its beginning.
        const origin = axis === "time" ? rounds[0].t : 0;
        const points = [`${x(origin)},${y(0)}`, ...rounds.map((round) => `${x(position(round))},${y(round.total)}`)];
        // Keep the two end labels apart when both runs finish close together.
        const labelY = y(end.total) + (index === 0 ? -8 : 16);
        return (
          <g key={slot}>
            <polyline className={`flight-line line-${slot}`} points={points.join(" ")} />
            <circle className={`flight-marker line-${slot}`} cx={x(position(end))} cy={y(end.total)} r={4} />
            <text className="flight-label" x={x(position(end)) + 9} y={labelY}>{slots[index]} · {finish(end)}</text>
          </g>
        );
      })}
    </svg>
  );
}

/* Key numbers */

function KeyNumbers({ runs }: { runs: TransportVisualProps["runs"] }) {
  const [a, b] = runs.map((run) => run.layers.transport);
  const shared = (pick: (transport: RunResult["layers"]["transport"]) => Metric | null) => {
    const [first, second] = [pick(a), pick(b)];
    return first && second && first.value === second.value ? first.value : null;
  };
  const mss = shared((transport) => transport.mss);
  const scale = shared((transport) => transport.windowScale);
  const facts: { term: string; values: (Metric | null)[]; meaning: string }[] = [
    {
      term: "Round-trip time (RTT)",
      values: [a.rtt, b.rtt],
      meaning: "How long a packet takes to reach the server and for its reply to come back, measured from the SYN to the "
        + "SYN-ACK. The TCP handshake costs one, and so does every step TCP takes to speed up.",
    },
    {
      term: "Maximum segment size (MSS)",
      values: [a.mss, b.mss],
      meaning: "The most data one TCP segment may carry, agreed in the handshake."
        + (mss === 1460 ? " 1,460 is a 1,500-byte Ethernet frame minus 20 bytes of IP header and 20 bytes of TCP header." : ""),
    },
    {
      term: "Window scale",
      values: [a.windowScale, b.windowScale],
      meaning: "TCP's window field is 16 bits, so on its own it cannot offer more than 65,535 bytes. The client asked to "
        + "multiply it by a power of two."
        + (scale !== null ? ` A scale of ${scale} multiplies it by ${whole.format(2 ** scale)}, up to ${formatBytes(65_535 * 2 ** scale)}.` : ""),
    },
    {
      term: "TCP segments",
      values: [a.segments, b.segments],
      meaning: "Segments observed in both directions. The download alone needs about its size divided by the MSS.",
    },
  ];

  return (
    <dl className="key-numbers">
      {facts.map(({ term, values, meaning }) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd className="key-values">
            {values.map((value, index) => (
              <span key={slots[index]}>
                <Slot slot={slots[index]} />
                {/* Header fields read better as exact byte counts than as rounded kilobytes. */}
                {!value ? <span className="unavailable">Unavailable</span>
                  : value.unit === "bytes" ? `${whole.format(value.value)} bytes` : formatMetric(value)}
              </span>
            ))}
          </dd>
          <dd className="key-meaning">{meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TransportVisual({ runs, labels }: TransportVisualProps) {
  const [axis, setAxis] = useState<Axis>("time");
  const series = runs.map(roundsOf);
  const firstBytes = runs.map((run) => eventOf(run, "FirstByte")?.t ?? 0);
  const columns = Math.min(bars.shown, Math.max(...series.map((rounds) => rounds.length)));
  const bytesEnd = Math.max(1, ...series.flatMap((rounds) => rounds.slice(0, columns).map((round) => round.bytes)));
  const heading = (index: number) => <div className="visual-row-label"><Slot slot={slots[index]} /> {labels[index]}</div>;

  return (
    <div className="transport">
      <section>
        <h3>Before the first byte, every step is a round trip</h3>
        <p className="visual-lede">
          Time runs downward, on the same scale for both runs. Each message waits for a reply, so the same steps take
          longer to the farther server. TCP's own messages are in colour. TLS and HTTP, which ride on top, are grey.
        </p>
        <div className="visual-rows">
          {runs.map((run, index) => (
            <div key={slots[index]}>
              {heading(index)}
              <Ladder run={run} slot={slots[index]} timeEnd={Math.max(...firstBytes, 1) * 1.04} />
            </div>
          ))}
        </div>
      </section>

      {columns > 0 && <section>
        <h3>Slow start: data delivered in each round trip</h3>
        <p className="visual-lede">
          TCP does not know how fast the path is, so it starts small and sends more each time a round trip succeeds.
          Each bar is what the server got through in one round trip, which is how its congestion window looks from the
          receiving end. The number under a bar is its growth over the bar before.
        </p>
        <div className="visual-rows">
          {series.map((rounds, index) => (
            <div key={slots[index]}>
              {heading(index)}
              {rounds.length
                ? <SlowStart rounds={rounds} slot={slots[index]} bytesEnd={bytesEnd} columns={columns} />
                : <p className="unavailable">No data rounds were captured.</p>}
            </div>
          ))}
        </div>
        {series.some((rounds) => rounds.slice(0, columns).some((round) => round.beforeResponse)) && (
          <p className="visual-facts">Paler bars arrived before the response began. They carry the server's TLS handshake.</p>
        )}
      </section>}

      {series.some((rounds) => rounds.length > columns) && <section>
        <div className="visual-heading">
          <h3>The whole download</h3>
          <div className="sizes" role="group" aria-label="Horizontal axis">
            <button type="button" aria-pressed={axis === "time"} onClick={() => setAxis("time")}>By time</button>
            <button type="button" aria-pressed={axis === "rounds"} onClick={() => setAxis("rounds")}>By round trip</button>
          </div>
        </div>
        <p className="visual-lede">
          {axis === "time"
            ? "Data delivered so far against the clock. A steeper line is a faster download, and the gap between the two lines is the time the farther run loses."
            : "Data delivered so far against the number of round trips used. A run that needs more round trips is getting less through in each one, and each of its round trips also takes longer."}
        </p>
        <Progress series={series} axis={axis} />
        <ul className="visual-legend" aria-label="Runs">
          {labels.map((label, index) => (
            <li key={slots[index]}><span className={`legend-line line-${slots[index].toLowerCase()}`} aria-hidden="true" /> {label}</li>
          ))}
        </ul>
      </section>}

      <section>
        <h3>Key numbers</h3>
        <KeyNumbers runs={runs} />
      </section>
    </div>
  );
}
