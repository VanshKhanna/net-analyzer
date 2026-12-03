import type { Layer, Metric, Regime, RunResult } from "../../contracts/types";

export type RunSlot = "A" | "B";
export type TimelineEvent = RunResult["timeline"][number];
export type SelectedEvent = { slot: RunSlot; event: TimelineEvent };

export const phaseDefinitions = [
  { key: "dns", label: "DNS" },
  { key: "tcpConnect", label: "TCP connect" },
  { key: "tlsHandshake", label: "TLS handshake" },
  { key: "serverWait", label: "Request to first byte" },
  { key: "transfer", label: "Body transfer" },
] as const;

export const layerLabels: Record<Layer, string> = {
  application: "Application",
  transport: "Transport",
  network: "Network",
  physical: "Physical",
};

export const regimeLabels: Record<Regime, string> = {
  baseline: "Baseline",
  latency: "Latency-limited",
  bandwidth: "Bandwidth-limited",
  window: "Window-limited",
};

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatDuration(ms: number) {
  return ms >= 1_000 ? `${number.format(ms / 1_000)} s` : `${number.format(ms)} ms`;
}

export function formatBytes(bytes: number) {
  if (bytes >= 1_000_000) return `${number.format(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${number.format(bytes / 1_000)} KB`;
  return `${number.format(bytes)} B`;
}

export function formatMetric(metric: Metric) {
  switch (metric.unit) {
    case "ms": return formatDuration(metric.value);
    case "bytes": return formatBytes(metric.value);
    case "count": return number.format(metric.value);
    case "pct": return `${number.format(metric.value)}%`;
    case "km": return `${number.format(metric.value)} km`;
    case "bps": return `${number.format(metric.value / 1_000_000)} Mbps`;
  }
}

export function firstByte(run: RunResult) {
  const { dns, tcpConnect, tlsHandshake, serverWait } = run.layers.application.phases;
  return dns.value + tcpConnect.value + (tlsHandshake?.value ?? 0) + serverWait.value;
}

export function comparisonInsight(a: RunResult, b: RunResult) {
  const firstByteChange = firstByte(b) - firstByte(a);
  const transferChange = b.layers.application.phases.transfer.value - a.layers.application.phases.transfer.value;

  if (firstByteChange === 0 && transferChange === 0) {
    return "Both runs have the same first-byte and body transfer times.";
  }
  if (Math.abs(transferChange) > Math.abs(firstByteChange)) {
    const slowerRun = transferChange > 0 ? "B" : "A";
    return `The response body takes ${formatDuration(Math.abs(transferChange))} longer to download in run ${slowerRun}.`;
  }
  const slowerRun = firstByteChange > 0 ? "B" : "A";
  return `Run ${slowerRun} reaches the first byte ${formatDuration(Math.abs(firstByteChange))} later.`;
}
