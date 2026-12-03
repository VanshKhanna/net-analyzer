import { useEffect, useRef, useState } from "react";
import type { Layer, RunDetailsResponse, SourceRegion } from "../../contracts/types";
import { loadPresets, runMeasurement } from "./api";
import { demoRuns, demoSources, demoTargets } from "./fixtures";
import { LayerDetails } from "./LayerDetails";
import { LayerStack } from "./LayerStack";
import { LayerVisual } from "./LayerVisual";
import { formatBytes, layerLabels } from "./results";
import type { SelectedEvent } from "./results";
import { Slot } from "./Slot";
import { Timeline } from "./Timeline";
import { WorldMap } from "./WorldMap";

function findRun(sourceId: string, targetId: string) {
  return demoRuns.find((run) => run.sourceId === sourceId && run.target.kind === "preset" && run.target.id === targetId);
}

// One download a region offers. Targets that share `region` are the same place at different sizes.
export interface TargetOption { id: string; region: string; label: string; sizeBytes: number; sizeLabel: string }
type TargetPair = readonly [TargetOption, TargetOption];

type RunState =
  | RunDetailsResponse
  | { status: "waiting" | "submitting" }
  | { status: "failed"; error: { message: string } };

function runStatus(run: RunState) {
  switch (run.status) {
    case "waiting": return "Waiting";
    case "submitting": return "Submitting";
    case "queued": return run.queuePosition ? `Queued · position ${run.queuePosition}` : "Queued";
    case "running": return "Measuring";
    case "done": return "Complete";
    case "failed": return "Failed";
  }
}

// A view's status is that of its least finished run, with a failure taking precedence.
const statusOrder: RunState["status"][] = ["failed", "running", "queued", "submitting", "waiting", "done"];
function viewStatus(runs: (RunState | undefined)[]) {
  const run = statusOrder.flatMap((status) => runs.find((run) => run?.status === status) ?? [])[0];
  return run && runStatus(run);
}

const targetLabel = (target: TargetOption) => `${target.label} · ${target.sizeLabel}`;

// Two regions are compared at every size they share. One region on both sides compares its sizes instead.
function comparisonViews(a: TargetOption[], b: TargetOption[]): { label: string; targets: TargetPair }[] {
  if (a[0].region === b[0].region) {
    const targets = [a[0], a[a.length - 1]] as const;
    return [{ label: targets.map((target) => target.sizeLabel).join(" vs "), targets }];
  }
  return a.flatMap((targetA) => {
    const targetB = b.find((target) => target.sizeBytes === targetA.sizeBytes);
    return targetB ? [{ label: targetA.sizeLabel, targets: [targetA, targetB] as const }] : [];
  });
}

// `?layer=transport&size=1` opens a specific view, so a state can be linked to or screenshotted.
const params = new URLSearchParams(window.location.search);
const initialLayer = (Object.keys(layerLabels) as Layer[]).find((key) => key === params.get("layer")) ?? "physical";
const initialView = Number(params.get("size")) || 0;

function Comparison({ sources, targets, demo = false }: {
  sources: SourceRegion[];
  targets: TargetOption[];
  demo?: boolean;
}) {
  const targetsFrom = (source: string) => targets.filter((target) => !demo || findRun(source, target.id))
    .sort((a, b) => a.sizeBytes - b.sizeBytes);
  const regionsOf = (available: TargetOption[]) => [...new Map(available.map((target) => [target.region, target])).values()];
  const defaultRegions = (source: string): readonly [string, string] => {
    const regions = regionsOf(targetsFrom(source));
    return [regions[0].region, (regions[1] ?? regions[0]).region];
  };

  const [sourceId, setSourceId] = useState(sources[0].id);
  const [regionIds, setRegionIds] = useState(() => defaultRegions(sourceId));
  const [viewIndex, setViewIndex] = useState(initialView);
  const [layer, setLayer] = useState<Layer>(initialLayer);
  const [selectedEvent, setSelectedEvent] = useState<SelectedEvent | null>(null);
  // Live runs by target ID.
  const [liveRuns, setLiveRuns] = useState<Record<string, RunState>>({});
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const busy = Object.values(liveRuns).some((run) => run.status !== "done" && run.status !== "failed");
  const availableTargets = targetsFrom(sourceId);
  const regions = regionsOf(availableTargets);
  const [targetsA, targetsB] = regionIds.map((region) => availableTargets.filter((target) => target.region === region));
  const views = comparisonViews(targetsA, targetsB);
  const view = views[viewIndex] ?? views[0];
  const result = (target: TargetOption) => {
    const run = demo ? findRun(sourceId, target.id) : liveRuns[target.id];
    return run?.status === "done" ? run : null;
  };
  const a = view && result(view.targets[0]);
  const b = view && result(view.targets[1]);
  const labels = view ? [targetLabel(view.targets[0]), targetLabel(view.targets[1])] as const : null;
  const failures = views.flatMap(({ targets }) => (["A", "B"] as const).flatMap((slot, index) => {
    const run = liveRuns[targets[index].id];
    // One region on both sides can show the same target in both slots.
    if (run?.status !== "failed" || (index === 1 && targets[0] === targets[1])) return [];
    return [{ slot, target: targets[index], message: run.error?.message ?? "The run failed." }];
  }));

  function selectSource(id: string) {
    setSourceId(id);
    selectRegions(defaultRegions(id));
  }

  function selectRegions(ids: readonly [string, string]) {
    setRegionIds(ids);
    setSelectedEvent(null);
    setLiveRuns({});
  }

  function selectView(index: number) {
    setViewIndex(index);
    setSelectedEvent(null);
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
    const update = (id: string, run: RunState) => {
      if (!signal.aborted) setLiveRuns((runs) => ({ ...runs, [id]: run }));
    };
    // Each view holds one or two distinct targets.
    const batches = views.map(({ targets }) => [...new Set(targets.map((target) => target.id))]);
    setSelectedEvent(null);
    setLiveRuns(Object.fromEntries(batches.flat().map((id) => [id, { status: "waiting" }])));

    // Smaller downloads go first, so their comparison is readable while the larger ones run.
    for (const batch of batches) {
      if (signal.aborted) break;
      await Promise.all(batch.map(async (id) => {
        update(id, { status: "submitting" });
        try {
          await runMeasurement({ sourceId, target: { kind: "preset", id } }, signal, (run) => update(id, run));
        } catch (error) {
          update(id, { status: "failed", error: { message: (error as Error).message } });
        }
      }));
    }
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
              <span className="picker-label"><Slot slot={slot} /> Target region</span>
              <select
                aria-label={`Target region ${slot}`}
                disabled={busy}
                value={regionIds[index]}
                onChange={(event) => selectRegions(
                  index === 0 ? [event.target.value, regionIds[1]] : [regionIds[0], event.target.value],
                )}
              >
                {regions.map(({ region, label }) => (
                  <option key={region} value={region}>{label === region ? label : `${label} · ${region}`}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="run-row">
          {!demo && <button className="run-button" type="button" disabled={busy} onClick={startComparison}>
            Run comparison
          </button>}
          <div className="sizes" role="group" aria-label="Download size">
            <span className="sizes-label">Download size</span>
            {views.map(({ label, targets }, index) => {
              const status = viewStatus(targets.map((target) => liveRuns[target.id]));
              return (
                <button key={label} type="button" aria-pressed={view === views[index]} onClick={() => selectView(index)}>
                  {label}{status && <span className="size-status"> · {status}</span>}
                </button>
              );
            })}
          </div>
        </div>
        {!demo && <div className="run-statuses" role="status">
          {failures.map(({ slot, target, message }) => (
            <p className="run-error" key={`${slot}-${target.id}`}><Slot slot={slot} /> {targetLabel(target)} failed · {message}</p>
          ))}
        </div>}
      </section>

      {a && b && labels && (
        <>
          <div className="explorer">
            <WorldMap runs={[a, b]} labels={labels} layer={layer} />
            <LayerStack layer={layer} onSelect={selectLayer} />
          </div>
          <section className="panel layers" aria-labelledby="layers-title">
            <h2 id="layers-title" className={`layer-title stack-${layer}`}>{layerLabels[layer]}</h2>
            <LayerVisual layer={layer} runs={[a, b]} labels={labels} />
            <LayerDetails
              layer={layer}
              runs={[a, b]}
              labels={labels}
              selectedEvent={selectedEvent}
              onSelectEvent={setSelectedEvent}
            />
          </section>
          <Timeline runs={[a, b]} labels={labels} selectedEvent={selectedEvent} />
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

  if (presets) {
    return (
      <Comparison
        sources={presets.sources}
        // Registry labels read "Virginia · 50 KB": the place, then the size as the operator names it.
        targets={presets.targets.map(({ id, label, region, sizeBytes }) => {
          const [place, size] = label.split(" · ");
          return { id, region, label: place, sizeBytes, sizeLabel: size ?? formatBytes(sizeBytes) };
        })}
      />
    );
  }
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
