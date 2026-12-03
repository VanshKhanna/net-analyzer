import { useEffect, useMemo, useRef, useState } from "react";
import { geoCentroid, geoGraticule10, geoInterpolate, geoNaturalEarth1, geoPath } from "d3-geo";
import type { GeoPermissibleObjects, GeoProjection } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import landTopology from "world-atlas/land-110m.json";
import type { Layer, RunResult } from "../../contracts/types";
import { formatDuration, formatMetric, roundTrip } from "./results";
import type { RunSlot } from "./results";
import { Slot } from "./Slot";

interface WorldMapProps {
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
  layer: Layer;
}

type Point = [number, number];
interface View { lon: number; scale: number; x: number; y: number }
interface Leg { from: 0 | 1; to: 0 | 1; ms: number; label: string }
interface Track { kind: "measured" | "light"; legs: Leg[] }

const WIDTH = 720;
const HEIGHT = 420;
const PADDING = { x: 120, y: 90 };
const MAX_SCALE = 620;
// One measured millisecond plays back as this many milliseconds of animation.
const SLOWDOWN = 14;
const HOLD_MS = 1_500;
const slots: readonly RunSlot[] = ["A", "B"];
const sideOffset: Record<RunSlot, number> = { A: -5, B: 5 };

const topology = landTopology as unknown as Topology;
const land = feature(topology, topology.objects.land);
const graticule = geoGraticule10();

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function project(view: View) {
  return geoNaturalEarth1().rotate([-view.lon, 0]).scale(view.scale).translate([view.x, view.y]);
}

// Centre the map on the paths (so a Pacific crossing is not split at the map edge) and zoom to fit them.
function fitView(paths: GeoPermissibleObjects): View {
  const lon = geoCentroid(paths)[0];
  const projection = geoNaturalEarth1().rotate([-lon, 0])
    .fitExtent([[PADDING.x, PADDING.y], [WIDTH - PADDING.x, HEIGHT - PADDING.y]], paths);
  const scale = Math.min(MAX_SCALE, projection.scale());
  projection.scale(scale).translate([0, 0]);
  const [[left, top], [right, bottom]] = geoPath(projection).bounds(paths);
  return { lon, scale, x: WIDTH / 2 - (left + right) / 2, y: HEIGHT / 2 - (top + bottom) / 2 };
}

function trip(ms: number, out: string, back: string): Leg[] {
  return [{ from: 0, to: 1, ms: ms / 2, label: out }, { from: 1, to: 0, ms: ms / 2, label: back }];
}

function tracksFor(run: RunResult, layer: Layer): Track[] {
  const rtt = roundTrip(run);
  const { phases } = run.layers.application;
  switch (layer) {
    case "physical":
      return [
        { kind: "measured", legs: trip(rtt, "Out", "Back") },
        { kind: "light", legs: trip(run.layers.physical.minRtt.value, "", "") },
      ];
    case "network":
      return [{ kind: "measured", legs: trip(rtt, "Out", "Back") }];
    case "transport": {
      const handshake = run.layers.transport.handshake?.value ?? phases.tcpConnect.value;
      return [{ kind: "measured", legs: [...trip(handshake, "SYN", "SYN-ACK"), { from: 0, to: 1, ms: rtt / 2, label: "ACK" }] }];
    }
    case "application":
      return [{
        kind: "measured",
        legs: [
          { from: 0, to: 0, ms: phases.dns.value, label: "DNS" },
          ...trip(phases.tcpConnect.value, "TCP", "TCP"),
          ...(phases.tlsHandshake ? trip(phases.tlsHandshake.value, "TLS", "TLS") : []),
          ...trip(phases.serverWait.value, "Request", "First byte"),
        ],
      }];
  }
}

const duration = (track: Track) => track.legs.reduce((sum, leg) => sum + leg.ms, 0);

function sample(track: Track, ms: number) {
  let start = 0;
  for (const leg of track.legs) {
    if (ms < start + leg.ms) {
      const progress = leg.ms ? (ms - start) / leg.ms : 1;
      return { along: leg.from + (leg.to - leg.from) * progress, label: leg.label, done: false };
    }
    start += leg.ms;
  }
  return { along: track.legs.at(-1)?.to ?? 0, label: "Done", done: true };
}

function useTween(target: View) {
  const [view, setView] = useState(target);
  const current = useRef(target);

  useEffect(() => {
    const from = current.current;
    if (reducedMotion()) {
      current.current = target;
      setView(target);
      return;
    }
    const started = performance.now();
    const turn = ((target.lon - from.lon + 540) % 360) - 180;
    const blend = (a: number, b: number, t: number) => a + (b - a) * t;
    let frame = requestAnimationFrame(function tick(now) {
      const progress = Math.min(1, (now - started) / 700);
      const eased = 1 - (1 - progress) ** 3;
      current.current = {
        lon: from.lon + turn * eased,
        scale: blend(from.scale, target.scale, eased),
        x: blend(from.x, target.x, eased),
        y: blend(from.y, target.y, eased),
      };
      setView(current.current);
      if (progress < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target.lon, target.scale, target.x, target.y]);

  return view;
}

function useClock(playing: boolean, resetKey: string) {
  const [elapsed, setElapsed] = useState(0);
  const total = useRef(0);

  useEffect(() => {
    total.current = 0;
    setElapsed(0);
  }, [resetKey]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      total.current += now - last;
      last = now;
      setElapsed(total.current);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  return elapsed;
}

// A point on the source-to-target arc, nudged sideways so runs that share a path stay distinguishable.
function pointOnArc(projection: GeoProjection, interpolate: (t: number) => Point, along: number, offset: number) {
  const [x, y] = projection(interpolate(along)) ?? [0, 0];
  const [x2, y2] = projection(interpolate(Math.min(1, along + .01))) ?? [x, y];
  const [x1, y1] = projection(interpolate(Math.max(0, along - .01))) ?? [x, y];
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  return [x - (y2 - y1) / length * offset, y + (x2 - x1) / length * offset] as const;
}

const percent = (value: number, size: number) => `${value / size * 100}%`;

export function WorldMap({ runs, labels, layer }: WorldMapProps) {
  const [playing, setPlaying] = useState(() => !reducedMotion());
  const source: Point = [runs[0].source.location.lon, runs[0].source.location.lat];
  const targets = runs.map((run): Point => [run.resolvedTarget.location.lon, run.resolvedTarget.location.lat]);
  const sharedPath = targets[0][0] === targets[1][0] && targets[0][1] === targets[1][1];
  const pointsKey = [source, ...targets].join("|");

  const targetView = useMemo(() => fitView({
    type: "MultiLineString",
    coordinates: targets.map((target) => [source, target]),
  }), [pointsKey]);
  const view = useTween(targetView);

  const projection = useMemo(() => project(view), [view]);
  const base = useMemo(() => {
    const path = geoPath(projection);
    return {
      sphere: path({ type: "Sphere" }) ?? "",
      land: path(land) ?? "",
      graticule: path(graticule) ?? "",
      arcs: targets.map((target) => path({ type: "LineString", coordinates: [source, target] }) ?? ""),
    };
  }, [projection, pointsKey]);

  const tracks = runs.map((run) => tracksFor(run, layer));
  const loopMs = Math.max(...tracks.flat().map(duration)) * SLOWDOWN + HOLD_MS;
  const elapsed = useClock(playing, `${runs[0].runId}|${runs[1].runId}|${layer}`);
  const simMs = (elapsed % loopMs) / SLOWDOWN;
  const interpolators = targets.map((target) => geoInterpolate(source, target) as (t: number) => Point);

  const [sourceX, sourceY] = projection(source) ?? [0, 0];
  const targetLabels = sharedPath
    ? [{ point: targets[0], slots: slots }]
    : targets.map((point, index) => ({ point, slots: [slots[index]] }));
  const distances = sharedPath ? [0] : [0, 1];

  return (
    <section className="panel map" aria-label="Request path">
      <div className="map-stage">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={
          `Map of the path from ${runs[0].source.label} to ${labels[0]} (${formatMetric(runs[0].layers.physical.distanceKm)}) `
          + `and to ${labels[1]} (${formatMetric(runs[1].layers.physical.distanceKm)}).`
        }>
          <path className="map-sphere" d={base.sphere} />
          <path className="map-graticule" d={base.graticule} />
          <path className="map-land" d={base.land} />

          {base.arcs.map((d, index) => (
            <path
              key={slots[index]}
              className={`map-arc arc-${slots[index].toLowerCase()}`}
              data-shared={sharedPath || undefined}
              d={d}
            />
          ))}

          {layer === "network" && runs.map((run, index) => {
            const hops = run.layers.network.inferredHops?.value;
            if (!hops) return null;
            return Array.from({ length: hops - 1 }, (_, hop) => {
              const [x, y] = pointOnArc(projection, interpolators[index], (hop + 1) / hops, sideOffset[slots[index]]);
              return <circle key={`${slots[index]}${hop}`} className={`map-hop arc-${slots[index].toLowerCase()}`} cx={x} cy={y} r={3} />;
            });
          })}

          <circle className="map-endpoint" cx={sourceX} cy={sourceY} r={5} />
          {targetLabels.map(({ point }) => {
            const [x, y] = projection(point) ?? [0, 0];
            return <circle key={point.join()} className="map-endpoint" cx={x} cy={y} r={5} />;
          })}

          {playing && tracks.map((runTracks, index) => runTracks.map((track) => {
            const { along, done } = sample(track, simMs);
            if (done) return null;
            const slot = slots[index];
            const [x, y] = pointOnArc(projection, interpolators[index], along, sideOffset[slot]);
            return (
              <circle
                key={`${slot}${track.kind}`}
                className={`map-pulse pulse-${track.kind} arc-${slot.toLowerCase()}`}
                cx={x}
                cy={y}
                r={track.kind === "light" ? 5 : 6}
              />
            );
          }))}
        </svg>

        <span className="map-label" style={{ left: percent(sourceX, WIDTH), top: percent(sourceY, HEIGHT) }}>
          {runs[0].source.label}
        </span>
        {targetLabels.map(({ point, slots: labelSlots }) => {
          const [x, y] = projection(point) ?? [0, 0];
          return (
            <span key={point.join()} className="map-label" style={{ left: percent(x, WIDTH), top: percent(y, HEIGHT) }}>
              {labelSlots.map((slot) => (
                <span key={slot}><Slot slot={slot} /> {labels[slots.indexOf(slot)]}</span>
              ))}
            </span>
          );
        })}
        {distances.map((index) => {
          const [x, y] = pointOnArc(projection, interpolators[index], .5, 0);
          return (
            <span key={index} className="map-distance" style={{ left: percent(x, WIDTH), top: percent(y, HEIGHT) }}>
              {formatMetric(runs[index].layers.physical.distanceKm)}
            </span>
          );
        })}
      </div>

      <div className="map-status">
        {runs.map((_, index) => {
          const track = tracks[index][0];
          const total = duration(track);
          return (
            <span key={slots[index]} className="map-run">
              <Slot slot={slots[index]} />
              {playing && <span className="map-step">{sample(track, simMs).label}</span>}
              <span className="map-clock">{formatDuration(Math.round(playing ? Math.min(simMs, total) : total))}</span>
            </span>
          );
        })}
        {layer === "physical" && <span className="map-key"><span className="ring" aria-hidden="true" />Light speed</span>}
        <button type="button" onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
      </div>
    </section>
  );
}
