import type { RunResult } from "../../contracts/types";
import { firstByte, formatDuration, phaseDefinitions } from "./results";
import type { SelectedEvent } from "./results";
import { Slot } from "./Slot";

interface TimelineProps {
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
  insight: string;
  selectedEvent: SelectedEvent | null;
}

const slots = ["A", "B"] as const;
const tickCount = 4;

function getAxisEnd(runs: TimelineProps["runs"]) {
  const elapsedTimes = runs.flatMap((run) => [
    run.layers.application.phases.total.value,
    firstByte(run) + run.layers.application.phases.transfer.value,
    ...run.timeline.map(({ t, dur }) => t + (dur ?? 0)),
  ]);
  const minimumStep = Math.max(1, ...elapsedTimes) / tickCount;
  const magnitude = 10 ** Math.floor(Math.log10(minimumStep));
  const step = [1, 2, 2.5, 5, 10].find((factor) => magnitude * factor >= minimumStep) ?? 10;
  return step * magnitude * tickCount;
}

export function Timeline({ runs, labels, insight, selectedEvent }: TimelineProps) {
  const axisEnd = getAxisEnd(runs);
  const selectedTime = selectedEvent?.event.t;
  const eventPosition = selectedTime === undefined ? undefined : `${selectedTime / axisEnd * 100}%`;

  return (
    <section className="panel timeline" id="request-timeline" aria-labelledby="timeline-title">
      <div className="section-heading">
        <h2 id="timeline-title">Request timeline</h2>
        <span className="timeline-caption">Elapsed time from run start</span>
      </div>
      <p className="insight" aria-live="polite">{insight}</p>
      <div className="chart">
        {runs.map((run, index) => {
          const slot = slots[index];
          const phases = run.layers.application.phases;
          const event = selectedEvent?.slot === slot ? selectedEvent.event : null;

          return (
            <div className="chart-row" key={slot}>
              <div className="chart-label"><Slot slot={slot} /> <span>{labels[index]}</span></div>
              <div className="chart-track" role="img" aria-label={`Run ${slot} phases. ${phaseDefinitions.map(({ key, label }) =>
                `${label} ${phases[key] === null ? "unavailable" : formatDuration(phases[key].value)}`,
              ).join(", ")}`}>
                <div className="chart-bar" aria-hidden="true">
                  {phaseDefinitions.map(({ key, label }) => {
                    const phase = phases[key];
                    if (phase === null || phase.value === 0) return null;
                    return (
                      <span
                        key={key}
                        className={`phase phase-${key}`}
                        style={{ width: `${phase.value / axisEnd * 100}%` }}
                        title={`${label} · ${formatDuration(phase.value)}`}
                      />
                    );
                  })}
                </div>
                {event && <span className="event-marker" aria-hidden="true" style={{ left: eventPosition }} />}
              </div>
              <span className="chart-total">{formatDuration(phases.total.value)}</span>
            </div>
          );
        })}
        <div className="chart-row chart-axis">
          <div className="axis-labels">
            {Array.from({ length: tickCount + 1 }, (_, index) => (
              <span key={index}>{formatDuration(axisEnd * index / tickCount)}</span>
            ))}
          </div>
        </div>
      </div>
      <ul className="chart-legend" aria-label="Timeline phases">
        {phaseDefinitions.map(({ key, label }) => (
          <li key={key}><span className={`swatch phase-${key}`} aria-hidden="true" />{label}</li>
        ))}
      </ul>
      {selectedEvent && (
        <p className="timeline-selection" aria-live="polite">
          <Slot slot={selectedEvent.slot} /> {selectedEvent.event.label} at {formatDuration(selectedEvent.event.t)}
          {selectedEvent.event.dur !== undefined && ` · ${formatDuration(selectedEvent.event.dur)} duration`}
        </p>
      )}
    </section>
  );
}
