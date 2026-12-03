import type { RunResult, SourceRegion } from "../../contracts/types";
import farLarge from "../../contracts/fixtures/far-large.json";
import farSmall from "../../contracts/fixtures/far-small.json";
import nearLarge from "../../contracts/fixtures/near-large.json";
import nearSmall from "../../contracts/fixtures/near-small.json";
import sources from "../../contracts/sources.json";
import { formatBytes } from "./results";

export const demoSources = sources as SourceRegion[];
export const demoRuns = [nearSmall, farSmall, nearLarge, farLarge] as RunResult[];
// Fixture targets carry no region, so the city stands in for it.
export const demoTargets = demoRuns.flatMap((run) => run.target.kind === "preset" ? [{
  id: run.target.id,
  region: run.resolvedTarget.location.city ?? run.target.id,
  label: run.resolvedTarget.location.city ?? run.target.id,
  sizeBytes: run.layers.application.bytes.value,
  sizeLabel: formatBytes(run.layers.application.bytes.value),
}] : []);
