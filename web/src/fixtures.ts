import type { RunResult, SourceRegion } from "../../contracts/types";
import farLarge from "../../contracts/fixtures/far-large.json";
import farSmall from "../../contracts/fixtures/far-small.json";
import nearLarge from "../../contracts/fixtures/near-large.json";
import nearSmall from "../../contracts/fixtures/near-small.json";
import sources from "../../contracts/sources.json";
import { formatBytes } from "./results";

export const demoSources = sources as SourceRegion[];
export const demoRuns = [nearSmall, farSmall, nearLarge, farLarge] as RunResult[];
export const demoTargets = demoRuns.flatMap((run) => run.target.kind === "preset" ? [{
  id: run.target.id,
  label: `${run.resolvedTarget.location.city ?? run.target.id} · ${formatBytes(run.layers.application.bytes.value)}`,
}] : []);

export const demoComparisons = [
  { label: "Distance at 4 KB", targets: [nearSmall.target.id, farSmall.target.id] },
  { label: "Payload size in Virginia", targets: [nearSmall.target.id, nearLarge.target.id] },
  { label: "Distance at 25 MB", targets: [nearLarge.target.id, farLarge.target.id] },
] as const;
