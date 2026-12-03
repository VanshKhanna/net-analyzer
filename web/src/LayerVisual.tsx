import type { Layer, RunResult } from "../../contracts/types";
import { firstByte, formatDuration, formatMetric, phaseDefinitions, roundTrip } from "./results";
import type { RunSlot } from "./results";
import { Slot } from "./Slot";
import { TransportVisual } from "./TransportVisual";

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
