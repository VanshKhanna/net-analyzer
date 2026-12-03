export type Layer = "application" | "transport" | "network" | "physical";
export type Source = "measured" | "inferred";
export type Regime = "baseline" | "latency" | "bandwidth" | "window";
export type RunStatus = "queued" | "running" | "done" | "failed";

export interface Metric {
  value: number;
  unit: "ms" | "bytes" | "count" | "pct" | "km" | "bps";
  source: Source;
  note?: string;
}

export interface Location {
  lat: number;
  lon: number;
  city?: string;
  country?: string;
  source: "registry" | "geoip";
  confidence: "high" | "low";
}

export interface SourceRegion {
  id: string;
  label: string;
  region: string;
  location: Location;
}

export interface PresetTarget {
  id: string;
  label: string;
  url: string;
  region: string;
  location: Location;
  sizeBytes: number;
}

export type TargetRef =
  | { kind: "preset"; id: string }
  | { kind: "custom"; url: string };

export interface RunRequest {
  sourceId: string;
  target: TargetRef;
  challengeToken?: string;
}

export interface ResolvedTarget {
  kind: TargetRef["kind"];
  id?: string;
  url: string;
  host: string;
  ip: string;
  port: number;
  location: Location;
  cdn?: string;
  sizeBytes?: number;
}

export type ErrorCode =
  | "INVALID_URL"
  | "TARGET_BLOCKED"
  | "RATE_LIMITED"
  | "QUEUE_FULL"
  | "TOO_LARGE"
  | "REDIRECT"
  | "TARGET_UNREACHABLE"
  | "TIMEOUT"
  | "CAPTURE_FAILED"
  | "INTERNAL";

export interface RunError {
  code: ErrorCode;
  message: string;
}

export interface RunSummary {
  runId: string;
  sourceId: string;
  target: TargetRef;
  status: RunStatus;
  queuePosition?: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: RunError;
}

export type CreateRunResponse = RunSummary & { status: "queued" };
export type RunDetailsResponse =
  | (RunSummary & { status: Exclude<RunStatus, "done"> })
  | RunResult;

export type SourceStatusResponse = Record<
  string,
  { capacity: number; running: number; queued: number }
>;

export interface Job {
  runId: string;
  sourceId: string;
  target: ResolvedTarget;
  limits: { maxBytes: number; maxSeconds: number };
  options: Record<string, never>;
}

export interface RunResult extends Omit<RunSummary, "queuePosition" | "error"> {
  status: "done";
  source: SourceRegion;
  resolvedTarget: ResolvedTarget;
  layers: {
    application: {
      httpVersion: string;
      status: number;
      tlsVersion: string | null;
      bytes: Metric;
      phases: {
        dns: Metric;
        tcpConnect: Metric;
        tlsHandshake: Metric | null;
        serverWait: Metric;
        transfer: Metric;
        total: Metric;
      };
    };
    // Null means the capture does not support a value for this run.
    transport: {
      handshake: Metric | null;
      rtt: Metric | null;
      mss: Metric | null;
      windowScale: Metric | null;
      segments: Metric | null;
      retransmits: Metric | null;
      rounds: { index: number; t: number; bytesInFlight: number; bytesDelivered: number }[];
    };
    network: {
      packetsSent: Metric | null;
      packetsReceived: Metric | null;
      headerOverheadPct: Metric | null;
      ttl: Metric | null;
      inferredHops: Metric | null;
      groMerged: boolean;
    };
    physical: {
      distanceKm: Metric;
      minRtt: Metric;
      measuredRtt: Metric | null;
      pctOfPhysics: Metric | null;
      serialization: Metric | null;
    };
  };
  timeline: {
    t: number;
    dur?: number;
    layer: Layer;
    kind: string;
    label: string;
    detail?: Record<string, unknown>;
  }[];
  regime: Regime;
  explanations: { layer: Layer | "summary"; text: string }[];
  artifacts: { pcapUrl?: string };
}
