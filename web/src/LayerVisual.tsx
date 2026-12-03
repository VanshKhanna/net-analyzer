import type { Layer, RunResult } from "../../contracts/types";
import { firstByte, formatBytes, formatDuration, formatMetric, phaseDefinitions, roundTrip } from "./results";
import type { RunSlot } from "./results";
import { Slot } from "./Slot";

interface LayerVisualProps {
  layer: Layer;
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
}

const slots: readonly RunSlot[] = ["A", "B"];
const number = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);

function PhysicalVisual({ runs, labels }: Omit<LayerVisualProps, "layer">) {
  // Bars fill at most 60% of the row so the value label always fits beside them.
  const axisEnd = Math.max(...runs.map(roundTrip)) / .6;
  return (
    <div className="visual-rows">
      {runs.map((run, index) => {
        const { minRtt, pctOfPhysics, distanceKm } = run.layers.physical;
        const measured = roundTrip(run);
        return (
          <div className="visual-row" key={slots[index]}>
            <div className="visual-row-label"><Slot slot={slots[index]} /> {formatMetric(distanceKm)}</div>
            <div className="bars">
              <span className="bar-name">Light speed</span>
              <span className="bar-track" title={`Light speed · ${formatDuration(minRtt.value)}`}>
                <span className="bar bar-floor" style={{ width: `${minRtt.value / axisEnd * 100}%` }} />
                <span className="bar-value">{formatDuration(minRtt.value)}</span>
              </span>
              <span className="bar-name">Measured</span>
              <span className="bar-track" title={`Measured · ${formatDuration(measured)}`}>
                <span className={`bar bar-${slots[index].toLowerCase()}`} style={{ width: `${measured / axisEnd * 100}%` }} />
                <span className="bar-value">
                  {formatDuration(measured)}
                  {pctOfPhysics && <span className="bar-aside"> · {number(pctOfPhysics.value / 100)}×</span>}
                </span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function NetworkVisual({ runs, labels }: Omit<LayerVisualProps, "layer">) {
  return (
    <div className="visual-rows">
      {runs.map((run, index) => {
        const { inferredHops, ttl, packetsSent, packetsReceived, headerOverheadPct } = run.layers.network;
        const facts = [
          packetsSent && `${formatMetric(packetsSent)} sent`,
          packetsReceived && `${formatMetric(packetsReceived)} received`,
          headerOverheadPct && `${formatMetric(headerOverheadPct)} headers`,
        ].filter(Boolean);
        return (
          <div className="visual-row" key={slots[index]}>
            <div className="visual-row-label"><Slot slot={slots[index]} /> {labels[index]}</div>
            {inferredHops ? (
              <div className="hops">
                <span className="hop-strip" aria-hidden="true">
                  {Array.from({ length: inferredHops.value }, (_, hop) => <i key={hop} className={`hop-${slots[index].toLowerCase()}`} />)}
                </span>
                <span>
                  ~{formatMetric(inferredHops)} hops
                  {ttl && <span className="bar-aside"> · TTL {formatMetric(ttl)}</span>}
                </span>
              </div>
            ) : <p className="unavailable">Hops unavailable</p>}
            {facts.length > 0 && <p className="visual-facts">{facts.join(" · ")}</p>}
          </div>
        );
      })}
    </div>
  );
}

const chart = { width: 680, height: 230, left: 62, right: 96, top: 14, bottom: 34 };

function axisTicks(max: number) {
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((factor) => magnitude * factor >= rough) ?? 10) * magnitude;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step);
}

function TransportVisual({ runs }: Omit<LayerVisualProps, "layer">) {
  const series = runs.map((run) => run.layers.transport.rounds);
  if (series.every((rounds) => rounds.length < 2)) {
    return (
      <p className="visual-note">
        Too small to grow the TCP window. The larger download shows it.
      </p>
    );
  }

  const timeTicks = axisTicks(Math.max(...series.flat().map((round) => round.t)));
  const byteTicks = axisTicks(Math.max(...series.flat().map((round) => round.bytesInFlight)));
  const timeEnd = timeTicks.at(-1)!;
  const bytesEnd = byteTicks.at(-1)!;
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const x = (t: number) => chart.left + t / timeEnd * plotWidth;
  const y = (bytes: number) => chart.top + plotHeight - bytes / bytesEnd * plotHeight;

  return (
    <figure className="flight-chart">
      <figcaption>Bytes in flight</figcaption>
      <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={
        `Bytes in flight over time. ${series.map((rounds, index) =>
          `Run ${slots[index]} peaks at ${formatBytes(Math.max(0, ...rounds.map((round) => round.bytesInFlight)))}`).join(". ")}.`
      }>
        {byteTicks.map((tick) => (
          <g key={tick}>
            <line className="chart-grid" x1={chart.left} x2={chart.left + plotWidth} y1={y(tick)} y2={y(tick)} />
            <text className="chart-tick" x={chart.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">{formatBytes(tick)}</text>
          </g>
        ))}
        {timeTicks.map((tick) => (
          <text key={tick} className="chart-tick" x={x(tick)} y={chart.height - 10} textAnchor="middle">{formatDuration(tick)}</text>
        ))}
        {series.map((rounds, index) => {
          if (rounds.length < 2) return null;
          const slot = slots[index].toLowerCase();
          const peak = rounds.reduce((best, round) => round.bytesInFlight >= best.bytesInFlight ? round : best);
          return (
            <g key={slot}>
              <polyline className={`flight-line line-${slot}`} points={rounds.map((round) => `${x(round.t)},${y(round.bytesInFlight)}`).join(" ")} />
              {rounds.map((round) => (
                <g key={round.index} className="flight-point">
                  <circle className={`flight-marker line-${slot}`} cx={x(round.t)} cy={y(round.bytesInFlight)} r={4} />
                  <circle className="flight-hit" cx={x(round.t)} cy={y(round.bytesInFlight)} r={12}>
                    <title>
                      {`Run ${slots[index]} · round ${round.index} at ${formatDuration(round.t)}\n`
                        + `${formatBytes(round.bytesInFlight)} in flight · ${formatBytes(round.bytesDelivered)} delivered`}
                    </title>
                  </circle>
                </g>
              ))}
              <text className="flight-label" x={x(peak.t) + 10} y={y(peak.bytesInFlight) - 9}>
                {slots[index]} · {formatBytes(peak.bytesInFlight)}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="visual-legend" aria-label="Runs">
        {series.map((rounds, index) => (
          <li key={slots[index]}>
            <span className={`legend-line line-${slots[index].toLowerCase()}`} aria-hidden="true" />
            Run {slots[index]}{rounds.length < 2 && " · single flight"}
          </li>
        ))}
      </ul>
    </figure>
  );
}

function ApplicationVisual({ runs, labels }: Omit<LayerVisualProps, "layer">) {
  return (
    <div className="visual-rows">
      {runs.map((run, index) => {
        const { phases } = run.layers.application;
        const steps = phaseDefinitions.filter(({ key }) => key !== "transfer" && phases[key] !== null);
        return (
          <div className="visual-row" key={slots[index]}>
            <div className="visual-row-label"><Slot slot={slots[index]} /> {labels[index]}</div>
            <p className="sum">
              {steps.map(({ key, label }, step) => (
                <span key={key} className="sum-term">
                  {step > 0 && <span className="sum-operator" aria-hidden="true">+</span>}
                  <span className={`swatch phase-${key}`} aria-hidden="true" />
                  {label} <strong>{formatDuration(phases[key]!.value)}</strong>
                </span>
              ))}
              <span className="sum-term">
                <span className="sum-operator" aria-hidden="true">=</span>
                <strong>{formatDuration(firstByte(run))}</strong> first byte
              </span>
            </p>
            <p className="visual-facts">
              {formatMetric(run.layers.application.bytes)} body {formatDuration(phases.transfer.value)}
              {" "}· total {formatDuration(phases.total.value)}
            </p>
          </div>
        );
      })}
    </div>
  );
}

export function LayerVisual({ layer, runs, labels }: LayerVisualProps) {
  switch (layer) {
    case "physical": return <PhysicalVisual runs={runs} labels={labels} />;
    case "network": return <NetworkVisual runs={runs} labels={labels} />;
    case "transport": return <TransportVisual runs={runs} labels={labels} />;
    case "application": return <ApplicationVisual runs={runs} labels={labels} />;
  }
}
