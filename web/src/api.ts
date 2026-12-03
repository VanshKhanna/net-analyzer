import type {
  CreateRunResponse, PresetTarget, RunDetailsResponse, RunError, RunRequest, SourceRegion,
} from "../../contracts/types";

async function request<T>(path: string, signal: AbortSignal, body?: RunRequest): Promise<T> {
  const response = await fetch(`/api${path}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => { throw new Error("Could not reach the run service."); });

  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("Could not reach the run service.");
  }
  if (!response.ok) {
    const error = await response.json() as Partial<RunError>;
    throw new Error(error.message ?? `The run service returned HTTP ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

export async function loadPresets(signal: AbortSignal) {
  const [sources, targets] = await Promise.all([
    request<SourceRegion[]>("/sources", signal),
    request<PresetTarget[]>("/targets", signal),
  ]);
  if (!sources.length || !targets.length) throw new Error("No live presets are available.");
  return { sources, targets };
}

export async function runMeasurement(
  body: RunRequest,
  signal: AbortSignal,
  onUpdate: (run: RunDetailsResponse) => void,
) {
  const expiresAt = performance.now() + 180_000;
  let run: RunDetailsResponse = await request<CreateRunResponse>("/runs", signal, body);
  while (!signal.aborted) {
    onUpdate(run);
    if (run.status === "done" || run.status === "failed") return;
    if (performance.now() >= expiresAt) throw new Error("Timed out waiting for this run.");
    await new Promise<void>((resolve) => window.setTimeout(resolve, 1_000));
    if (!signal.aborted) {
      run = await request<RunDetailsResponse>(`/runs/${encodeURIComponent(run.runId)}`, signal);
    }
  }
}
