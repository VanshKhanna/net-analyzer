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

export function roundTrip(run: RunResult) {
  return run.layers.physical.measuredRtt?.value
    ?? run.layers.transport.rtt?.value
    ?? run.layers.application.phases.tcpConnect.value;
}

// Top (application) to bottom (physical), as the stack is drawn.
export const layerOrder: readonly Layer[] = ["application", "transport", "network", "physical"];
