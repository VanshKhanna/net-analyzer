import { useState } from "react";
import type { Layer } from "../../contracts/types";
import { demoComparisons, demoRuns, demoSources, demoTargets } from "./fixtures";
import { LayerDetails } from "./LayerDetails";
import { comparisonInsight, firstByte, formatDuration, layerLabels } from "./results";
import type { SelectedEvent } from "./results";
import { Slot } from "./Slot";
import { Timeline } from "./Timeline";

function findRun(sourceId: string, targetId: string) {
  return demoRuns.find((run) => run.sourceId === sourceId && run.target.kind === "preset" && run.target.id === targetId);
}

function MetricCard({ label, a, b }: { label: string; a: number | null; b: number | null }) {
  const difference = a === null || b === null ? null : b - a;
  return (
    <div className="metric-card">
      <div className="metric-heading">
        <h2>{label}</h2>
        {difference !== null && (
          <span className="delta" title="Run B minus run A">
            <span className="sr-only">Run B minus run A: </span>
            {difference > 0 ? "+" : difference < 0 ? "−" : ""}{formatDuration(Math.abs(difference))}
          </span>
        )}
      </div>
      <dl className="metric-values">
        <div>
          <dt><Slot slot="A" /></dt>
          <dd>{a === null ? "Unavailable" : formatDuration(a)}</dd>
        </div>
        <div>
          <dt><Slot slot="B" /></dt>
          <dd>{b === null ? "Unavailable" : formatDuration(b)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function App() {
  const [sourceId, setSourceId] = useState(demoSources[0].id);
  const [targetIds, setTargetIds] = useState<readonly [string, string]>(demoComparisons[0].targets);
  const [layer, setLayer] = useState<Layer>("application");
  const [selectedEvent, setSelectedEvent] = useState<SelectedEvent | null>(null);
  const availableTargets = demoTargets.filter((target) => findRun(sourceId, target.id));
  const a = findRun(sourceId, targetIds[0]);
  const b = findRun(sourceId, targetIds[1]);
  const labels = targetIds.map((id) => availableTargets.find((target) => target.id === id)?.label ?? id);

  function selectSource(id: string) {
    const targets = demoTargets.filter((target) => findRun(id, target.id));
    if (!targets.length) return;
    setSourceId(id);
    setTargetIds([targets[0].id, (targets[1] ?? targets[0]).id]);
    setSelectedEvent(null);
  }

  function selectTargets(ids: readonly [string, string]) {
    setTargetIds(ids);
    setSelectedEvent(null);
  }

  function selectLayer(nextLayer: Layer) {
    setLayer(nextLayer);
    setSelectedEvent(null);
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
            Net Analyzer
          </div>
          <span className="demo-label"><span aria-hidden="true" />Demo data</span>
        </div>
      </header>
      <main>
        <div className="intro">
          <h1>Compare requests</h1>
          <p>See how distance and payload size affect an HTTP request.</p>
        </div>

        <section className="panel setup" aria-label="Comparison setup">
          <div className="pickers">
            <label className="picker">
              <span className="picker-label">Source region</span>
              <select value={sourceId} onChange={(event) => selectSource(event.target.value)}>
                {demoSources.filter((source) => demoRuns.some((run) => run.sourceId === source.id)).map((source) => (
                  <option key={source.id} value={source.id}>{source.label} · {source.region}</option>
                ))}
              </select>
            </label>
            {(["A", "B"] as const).map((slot, index) => (
              <label key={slot} className="picker">
                <span className="picker-label"><Slot slot={slot} /> Target</span>
                <select
                  aria-label={`Target ${slot}`}
                  value={targetIds[index]}
                  onChange={(event) => selectTargets(
                    index === 0 ? [event.target.value, targetIds[1]] : [targetIds[0], event.target.value],
                  )}
                >
                  {availableTargets.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="examples" role="group" aria-label="Suggested comparisons">
            <span className="examples-label">Try a comparison</span>
            {demoComparisons.filter(({ targets }) => targets.every((id) => findRun(sourceId, id))).map(({ label, targets }) => (
              <button
                key={label}
                type="button"
                aria-pressed={targetIds[0] === targets[0] && targetIds[1] === targets[1]}
                onClick={() => selectTargets(targets)}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        {a && b && (
          <>
            <section className="metrics" aria-label="Key timing metrics">
              <MetricCard label="Total time" a={a.layers.application.phases.total.value} b={b.layers.application.phases.total.value} />
              <MetricCard label="Time to first byte" a={firstByte(a)} b={firstByte(b)} />
              <MetricCard label="Round-trip time" a={a.layers.transport.rtt?.value ?? null} b={b.layers.transport.rtt?.value ?? null} />
            </section>

            <Timeline
              runs={[a, b]}
              labels={[labels[0], labels[1]]}
              insight={comparisonInsight(a, b)}
              selectedEvent={selectedEvent}
            />

            <section className="panel layers" aria-labelledby="layers-title">
              <div className="section-heading">
                <h2 id="layers-title">Inspect the layers</h2>
              </div>
              <div className="layer-tabs" role="group" aria-label="Network layer">
                {(Object.keys(layerLabels) as Layer[]).map((key) => (
                  <button key={key} type="button" aria-pressed={key === layer} onClick={() => selectLayer(key)}>
                    {layerLabels[key]}
                  </button>
                ))}
              </div>
              <LayerDetails
                layer={layer}
                runs={[a, b]}
                labels={[labels[0], labels[1]]}
                selectedEvent={selectedEvent}
                onSelectEvent={setSelectedEvent}
              />
            </section>
          </>
        )}
      </main>
    </>
  );
}
