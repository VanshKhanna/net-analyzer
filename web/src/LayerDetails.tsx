import type { Layer, Location, Metric, RunResult } from "../../contracts/types";
import { formatBytes, formatDuration, formatMetric, layerLabels, phaseDefinitions, regimeLabels } from "./results";
import type { SelectedEvent } from "./results";
import { Slot } from "./Slot";

type MetricValue = Metric | string | null;

interface LayerDetailsProps {
  layer: Layer;
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
  selectedEvent: SelectedEvent | null;
  onSelectEvent: (event: SelectedEvent | null) => void;
}

function locationConfidence(location: Location) {
  const confidence = location.confidence === "high" ? "High" : "Low";
  const source = location.source === "registry" ? "Registry" : "GeoIP";
  return `${confidence} · ${source}`;
}

function metricsFor(run: RunResult, layer: Layer): readonly (readonly [string, MetricValue])[] {
  switch (layer) {
    case "application": {
      const { httpVersion, status, tlsVersion, bytes, phases } = run.layers.application;
      return [
        ["HTTP response", `HTTP/${httpVersion} · ${status}`],
        ["TLS version", tlsVersion],
        ["Response body", bytes],
        ...phaseDefinitions.map(({ key, label }) => [label, phases[key]] as const),
        ["Total", phases.total],
      ];
    }
    case "transport": {
      const { handshake, rtt, mss, windowScale, segments, retransmits } = run.layers.transport;
      return [
        ["TCP handshake", handshake],
        ["Round-trip time", rtt],
        ["Maximum segment size", mss],
        ["Window scale", windowScale],
        ["TCP segments", segments],
        ["Retransmissions", retransmits],
      ];
    }
    case "network": {
      const { packetsSent, packetsReceived, headerOverheadPct, ttl, inferredHops, groMerged } = run.layers.network;
      return [
        ["Packets sent", packetsSent],
        ["Packets received", packetsReceived],
        ["Header overhead", headerOverheadPct],
        ["Time to live (TTL)", ttl],
        ["Estimated hops", inferredHops],
        ["Receive offload merged packets", groMerged ? "Yes" : "No"],
      ];
    }
    case "physical": {
      const { distanceKm, minRtt, measuredRtt, pctOfPhysics, serialization } = run.layers.physical;
      return [
        ["Great-circle distance", distanceKm],
        ["Modeled minimum RTT", minRtt],
        ["Measured RTT", measuredRtt],
        ["RTT as % of minimum", pctOfPhysics],
        ["Serialization time", serialization],
        ["Source location confidence", locationConfidence(run.source.location)],
        ["Target location confidence", locationConfidence(run.resolvedTarget.location)],
      ];
    }
  }
}

function MetricCell({ value }: { value: MetricValue }) {
  if (value === null) return <span className="unavailable">Unavailable</span>;
  if (typeof value === "string") return <span>{value}</span>;

  return (
    <>
      <div className="reading">
        <span>{formatMetric(value)}</span>
        <span className={`source-tag source-${value.source}`}>{value.source}</span>
      </div>
      {value.note && <div className="metric-note">{value.note}</div>}
    </>
  );
}

export function LayerDetails({ layer, runs, labels, selectedEvent, onSelectEvent }: LayerDetailsProps) {
  const [a, b] = runs;
  const metricsA = metricsFor(a, layer);
  const metricsB = metricsFor(b, layer);

  return (
    <div className="layer-content">
      <details className="all-metrics">
        <summary>Details</summary>
      <div className="run-details">
        {runs.map((run, index) => {
          const slot = index === 0 ? "A" : "B";
          const explanation = run.explanations.find((entry) => entry.layer === layer)?.text;
          const summary = run.explanations.find((entry) => entry.layer === "summary")?.text;
          return (
            <article key={slot} className="run-detail">
              <h3><Slot slot={slot} /> {labels[index]}</h3>
              <p className="regime" data-regime={run.regime} title={summary}>{regimeLabels[run.regime]}</p>
              {explanation && <p className="explanation">{explanation}</p>}
            </article>
          );
        })}
      </div>

      <table className="layer-metrics" aria-label={`${layerLabels[layer]} metrics`}>
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col">Run A</th>
            <th scope="col">Run B</th>
          </tr>
        </thead>
        <tbody>
          {metricsA.map(([label, value], index) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td><MetricCell value={value} /></td>
              <td><MetricCell value={metricsB[index][1]} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      {layer === "transport" && runs.some((run) => run.layers.transport.rounds.length > 0) && (
        <div className="run-details rounds">
          {runs.map((run, index) => {
            const rounds = run.layers.transport.rounds;
            if (!rounds.length) return null;
            const slot = index === 0 ? "A" : "B";
            return (
              <details key={slot}>
                <summary>Run {slot} acknowledgment intervals</summary>
                <table aria-label={`Run ${slot} acknowledgment intervals`}>
                  <thead>
                    <tr>
                      <th scope="col">Interval</th>
                      <th scope="col">Start time</th>
                      <th scope="col">This interval</th>
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rounds.map((round, roundIndex) => (
                      <tr key={round.index}>
                        <th scope="row">{round.index + 1}</th>
                        <td>{formatDuration(round.t)}</td>
                        <td>{formatBytes(round.bytesDelivered - (rounds[roundIndex - 1]?.bytesDelivered ?? 0))}</td>
                        <td>{formatBytes(round.bytesDelivered)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            );
          })}
        </div>
      )}

      {runs.some((run) => run.timeline.some((event) => event.layer === layer)) && (
        <div className="events">
          <div className="event-heading">
            <h3>Capture events</h3>
            {selectedEvent && <a href="#request-timeline">View selection on timeline</a>}
          </div>
          <div className="run-details">
            {runs.map((run, index) => {
              const slot = index === 0 ? "A" : "B";
              const events = run.timeline.filter((event) => event.layer === layer).sort((a, b) => a.t - b.t);
              return (
                <div key={slot} className="event-list" role="group" aria-label={`Run ${slot} capture events`}>
                  <div className="event-list-label"><Slot slot={slot} /> {labels[index]}</div>
                  {events.length === 0 && <p className="unavailable">No events recorded for this layer.</p>}
                  {events.map((event, eventIndex) => {
                    const selected = selectedEvent?.slot === slot && selectedEvent.event === event;
                    return (
                      <button
                        type="button"
                        key={eventIndex}
                        aria-pressed={selected}
                        onClick={() => onSelectEvent(selected ? null : { slot, event })}
                      >
                        <span>{event.label}</span><span className="event-time">{formatDuration(event.t)}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
      </details>
    </div>
  );
}
