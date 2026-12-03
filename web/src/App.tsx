import { useState } from "react";
import type { Layer } from "../../contracts/types";
import { demoComparisons, demoRuns, demoSources, demoTargets } from "./fixtures";
import { LayerDetails } from "./LayerDetails";
import { LayerStack } from "./LayerStack";
import { LayerVisual } from "./LayerVisual";
import { layerLabels } from "./results";
import type { SelectedEvent } from "./results";
import { Slot } from "./Slot";
import { Timeline } from "./Timeline";
import { WorldMap } from "./WorldMap";

function findRun(sourceId: string, targetId: string) {
  return demoRuns.find((run) => run.sourceId === sourceId && run.target.kind === "preset" && run.target.id === targetId);
}

// `?layer=transport&compare=2` opens a specific view, so a state can be linked to or screenshotted.
const params = new URLSearchParams(window.location.search);
const initialLayer = (Object.keys(layerLabels) as Layer[]).find((key) => key === params.get("layer")) ?? "physical";
const initialComparison = demoComparisons[Number(params.get("compare"))] ?? demoComparisons[0];

export function App() {
  const [sourceId, setSourceId] = useState(demoSources[0].id);
  const [targetIds, setTargetIds] = useState<readonly [string, string]>(initialComparison.targets);
  const [layer, setLayer] = useState<Layer>(initialLayer);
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
        </div>

        <section className="panel setup" aria-label="Comparison setup">
          <div className="pickers">
            <label className="picker">
              <span className="picker-label">Source</span>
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
            <span className="examples-label">Try</span>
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
            <div className="explorer">
              <WorldMap runs={[a, b]} labels={[labels[0], labels[1]]} layer={layer} />
              <LayerStack layer={layer} onSelect={selectLayer} />
            </div>

            <section className="panel layers" aria-labelledby="layers-title">
              <h2 id="layers-title" className={`layer-title stack-${layer}`}>{layerLabels[layer]}</h2>
              <LayerVisual layer={layer} runs={[a, b]} labels={[labels[0], labels[1]]} />
              <LayerDetails
                layer={layer}
                runs={[a, b]}
                labels={[labels[0], labels[1]]}
                selectedEvent={selectedEvent}
                onSelectEvent={setSelectedEvent}
              />
            </section>

            <Timeline
              runs={[a, b]}
              labels={[labels[0], labels[1]]}
              selectedEvent={selectedEvent}
            />
          </>
        )}
      </main>
    </>
  );
}
