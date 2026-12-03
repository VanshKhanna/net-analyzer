import { useEffect, useRef, useState } from "react";
import type { Layer, PresetTarget, RunDetailsResponse, SourceRegion } from "../../contracts/types";
import { loadPresets, runMeasurement } from "./api";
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

type RunState = RunDetailsResponse | { status: "submitting" } | { status: "failed"; error: { message: string } };

function runStatus(run: RunState) {
  switch (run.status) {
    case "submitting": return "Submitting";
    case "queued": return run.queuePosition ? `Queued · position ${run.queuePosition}` : "Queued";
    case "running": return "Measuring";
    case "done": return "Complete";
    case "failed": return run.error ? `Failed · ${run.error.message}` : "Failed";
  }
}

// `?layer=transport&compare=2` opens a specific view, so a state can be linked to or screenshotted.
const params = new URLSearchParams(window.location.search);
const initialLayer = (Object.keys(layerLabels) as Layer[]).find((key) => key === params.get("layer")) ?? "physical";
const initialComparison = demoComparisons[Number(params.get("compare"))] ?? demoComparisons[0];

function Comparison({ sources, targets, demo = false }: {
  sources: SourceRegion[];
  targets: Pick<PresetTarget, "id" | "label">[];
  demo?: boolean;
}) {
  const [sourceId, setSourceId] = useState(sources[0].id);
  const [targetIds, setTargetIds] = useState<readonly [string, string]>(
    demo ? initialComparison.targets : [targets[0].id, (targets[1] ?? targets[0]).id],
  );
  const [layer, setLayer] = useState<Layer>(initialLayer);
  const [selectedEvent, setSelectedEvent] = useState<SelectedEvent | null>(null);
  const [liveRuns, setLiveRuns] = useState<[RunState | null, RunState | null]>([null, null]);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const busy = liveRuns.some((run) => run && run.status !== "done" && run.status !== "failed");
  const availableTargets = demo ? targets.filter((target) => findRun(sourceId, target.id)) : targets;
  const [liveA, liveB] = liveRuns;
  const a = demo ? findRun(sourceId, targetIds[0]) : liveA?.status === "done" ? liveA : null;
  const b = demo ? findRun(sourceId, targetIds[1]) : liveB?.status === "done" ? liveB : null;
  const labels = targetIds.map((id) => availableTargets.find((target) => target.id === id)?.label ?? id);

  function selectSource(id: string) {
    const nextTargets = demo ? targets.filter((target) => findRun(id, target.id)) : targets;
    setSourceId(id);
    selectTargets([nextTargets[0].id, (nextTargets[1] ?? nextTargets[0]).id]);
  }

  function selectTargets(ids: readonly [string, string]) {
    setTargetIds(ids);
    setSelectedEvent(null);
    setLiveRuns([null, null]);
  }

  function selectLayer(nextLayer: Layer) {
    setLayer(nextLayer);
    setSelectedEvent(null);
  }

  async function startComparison() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setSelectedEvent(null);
    setLiveRuns([{ status: "submitting" }, { status: "submitting" }]);

    await Promise.all(targetIds.map(async (id, index) => {
      function update(run: RunState) {
        if (!signal.aborted) {
          setLiveRuns(([a, b]) => index === 0 ? [run, b] : [a, run]);
        }
      }
      try {
        await runMeasurement({ sourceId, target: { kind: "preset", id } }, signal, update);
      } catch (error) {
        update({ status: "failed", error: { message: (error as Error).message } });
      }
    }));
    active.current = null;
  }

  return (
    <>
      <section className="panel setup" aria-label="Comparison setup">
        <div className="pickers">
          <label className="picker">
            <span className="picker-label">Source</span>
            <select disabled={busy} value={sourceId} onChange={(event) => selectSource(event.target.value)}>
              {sources.filter((source) => !demo || demoRuns.some((run) => run.sourceId === source.id)).map((source) => (
                <option key={source.id} value={source.id}>{source.label} · {source.region}</option>
              ))}
            </select>
          </label>
          {(["A", "B"] as const).map((slot, index) => (
            <label key={slot} className="picker">
              <span className="picker-label"><Slot slot={slot} /> Target</span>
              <select
                aria-label={`Target ${slot}`}
                disabled={busy}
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
        {demo ? <div className="examples" role="group" aria-label="Suggested comparisons">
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
        </div> : <div className="live-actions">
          <button className="run-button" type="button" disabled={busy} onClick={startComparison}>Run comparison</button>
          <div className="run-statuses" role="status">
            {(["A", "B"] as const).map((slot, index) => {
              const run = liveRuns[index];
              return run && (
                <span className={run.status === "failed" ? "run-error" : undefined} key={slot}>
                  <Slot slot={slot} /> {runStatus(run)}
                </span>
              );
            })}
          </div>
        </div>}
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
    </>
  );
}

function LiveComparison() {
  const [presets, setPresets] = useState<Awaited<ReturnType<typeof loadPresets>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadPresets(controller.signal).then((presets) => {
      if (!controller.signal.aborted) setPresets(presets);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [attempt]);

  if (presets) return <Comparison {...presets} />;
  return (
    <section className="panel setup" aria-label="Comparison setup">
      {error ? <div className="run-statuses" role="alert">
        <p className="run-error">{error}</p>
        <button className="run-button" type="button" onClick={() => {
          setError(null);
          setAttempt(attempt + 1);
        }}>Retry connection</button>
      </div> : <p role="status">Loading live presets…</p>}
    </section>
  );
}

export function App() {
  const [live, setLive] = useState(false);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
            Net Analyzer
          </div>
          <div className="mode-picker" role="group" aria-label="Data source">
            <button type="button" aria-pressed={!live} onClick={() => setLive(false)}>Demo data</button>
            <button type="button" aria-pressed={live} onClick={() => setLive(true)}>Live runs</button>
          </div>
        </div>
      </header>
      <main>
        <div className="intro">
          <h1>Compare requests</h1>
        </div>
        {live ? <LiveComparison /> : <Comparison demo sources={demoSources} targets={demoTargets} />}
      </main>
    </>
  );
}
