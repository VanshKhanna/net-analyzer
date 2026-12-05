import type { RunResult } from "../../contracts/types";
import { firstByte, formatDuration, phaseDefinitions } from "./results";
import type { SelectedEvent, TimelineEvent } from "./results";
import { Slot } from "./Slot";

export interface TimelineProps {
  runs: readonly [RunResult, RunResult];
  labels: readonly [string, string];
  selectedEvent: SelectedEvent | null;
}

const slots = ["A", "B"] as const;
const tickCount = 4;
const requestStages = [
  { key: "setup", label: "Getting ready to send the request" },
  { key: "serverWait", label: "Request sent → First response byte" },
  { key: "transfer", label: "First response byte → Download complete" },
] as const;

function getAxisEnd(elapsedTimes: number[]) {
  const minimumStep = Math.max(1, ...elapsedTimes) / tickCount;
  const magnitude = 10 ** Math.floor(Math.log10(minimumStep));
  const step = [1, 2, 2.5, 5, 10].find((factor) => magnitude * factor >= minimumStep) ?? 10;
  return step * magnitude * tickCount;
}

function requestTiming(run: RunResult) {
  const { total, transfer, serverWait } = run.layers.application.phases;
  const complete = total.value;
  const firstResponse = Math.max(0, complete - transfer.value);
  const requestSent = Math.max(0, firstResponse - serverWait.value);
  return { requestSent, firstResponse, complete };
}

function chartPhases(run: RunResult, timing?: ReturnType<typeof requestTiming>) {
  if (!timing) {
    const { phases } = run.layers.application;
    return phaseDefinitions.map((phase) => ({ ...phase, duration: phases[phase.key]?.value ?? null }));
  }

  const { requestSent, firstResponse, complete } = timing;
  const durations = { setup: requestSent, serverWait: firstResponse - requestSent, transfer: complete - firstResponse };
  return requestStages.map((stage) => ({ ...stage, duration: durations[stage.key] }));
}

function requestEventTime(run: RunResult, event: TimelineEvent) {
  if (event.kind === "DNS") return 0;
  const total = run.layers.application.phases.total.value;
  const complete = run.timeline.find(({ kind }) => kind === "Complete");
  // Capture time includes collector setup. Align request events with the measured download's endpoint.
  const offset = (complete?.t ?? total) - total;
  return Math.max(0, Math.min(total, event.t - offset));
}

export function Timeline({ runs, labels, selectedEvent, application = false }: TimelineProps & { application?: boolean }) {
  const requestTimings = application ? runs.map(requestTiming) : null;
  const axisEnd = getAxisEnd(requestTimings
    ? requestTimings.map(({ complete }) => complete)
    : runs.flatMap((run) => [
      run.layers.application.phases.total.value,
      firstByte(run) + run.layers.application.phases.transfer.value,
      ...run.timeline.map(({ t, dur }) => t + (dur ?? 0)),
    ]));
  const selectedTime = application && selectedEvent
    ? requestEventTime(runs[slots.indexOf(selectedEvent.slot)], selectedEvent.event)
    : selectedEvent?.event.t;
  const eventPosition = selectedTime === undefined ? undefined : `${selectedTime / axisEnd * 100}%`;
  const Heading = application ? "h3" : "h2";

  return (
    <>
      <section className={`panel timeline${application ? " application-timeline" : ""}`} id="request-timeline" aria-labelledby="timeline-title">
        <div className="section-heading">
          <Heading id="timeline-title">{application ? "Download timeline" : "Timeline"}</Heading>
        </div>
        <div className="chart">
          {runs.map((run, index) => {
            const slot = slots[index];
            const { total } = run.layers.application.phases;
            const timing = requestTimings?.[index];
            const phases = chartPhases(run, timing);
            const milestones = timing ? [
              { key: "request", label: "Request sent", time: timing.requestSent },
              { key: "first-byte", label: "First response byte", time: timing.firstResponse },
              { key: "complete", label: "Download complete", time: timing.complete },
            ] : [];
            const description = timing
              ? `Run ${slot}. Start at 0 ms. ${milestones.map(({ label, time }) => `${label} at ${formatDuration(time)}`).join(". ")}.`
              : `Run ${slot} phases. ${phases.map(({ label, duration }) =>
                `${label} ${duration === null ? "unavailable" : formatDuration(duration)}`,
              ).join(", ")}`;

            return (
              <div className="chart-row" key={slot}>
                <div className="chart-label"><Slot slot={slot} /> <span>{labels[index]}</span></div>
                <div className="chart-track" role="img" aria-label={description}>
                  <div className="chart-bar" aria-hidden="true">
                    {phases.map(({ key, label, duration }) => {
                      if (duration === null || duration === 0) return null;
                      return (
                        <span
                          key={key}
                          className={`phase phase-${key}`}
                          style={{ width: `${duration / axisEnd * 100}%` }}
                          title={`${label} · ${formatDuration(duration)}`}
                        />
                      );
                    })}
                  </div>
                  {milestones.map(({ key, label, time }) => (
                    <span
                      key={key}
                      className={`request-milestone milestone-${key}`}
                      style={{ left: `${time / axisEnd * 100}%` }}
                      title={`${label} at ${formatDuration(time)}`}
                      aria-hidden="true"
                    />
                  ))}
                  {selectedEvent?.slot === slot && <span className="event-marker" aria-hidden="true" style={{ left: eventPosition }} />}
                </div>
                <span className="chart-total">{formatDuration(total.value)}</span>
              </div>
            );
          })}
          <div className="chart-row chart-axis">
            <div className="axis-labels">
              {Array.from({ length: tickCount + 1 }, (_, index) => (
                <span key={index}>{application && index === 0 ? "Start" : formatDuration(axisEnd * index / tickCount)}</span>
              ))}
            </div>
          </div>
        </div>
        <ul className="chart-legend" aria-label="Timeline phases">
          {(application ? requestStages : phaseDefinitions).map(({ key, label }) => (
            <li key={key}><span className={`swatch phase-${key}`} aria-hidden="true" />{label}</li>
          ))}
        </ul>
        {selectedEvent && selectedTime !== undefined && (
          <p className="timeline-selection" aria-live="polite">
            <Slot slot={selectedEvent.slot} /> {selectedEvent.event.label} at {formatDuration(selectedTime)}
            {selectedEvent.event.dur !== undefined && ` · ${formatDuration(selectedEvent.event.dur)} duration`}
          </p>
        )}
      </section>

      {requestTimings && (
        <>
          <table className="request-times" aria-label="Download time comparison">
            <thead>
              <tr>
                <th scope="col">Destination</th>
                <th scope="col">Time to first response byte</th>
                <th scope="col">Time to receive the rest</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {requestTimings.map(({ firstResponse, complete }, index) => (
                <tr key={slots[index]}>
                  <th scope="row"><Slot slot={slots[index]} /> {labels[index]}</th>
                  <td><strong>{formatDuration(firstResponse)}</strong></td>
                  <td><strong>{formatDuration(complete - firstResponse)}</strong></td>
                  <td>{formatDuration(complete)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="visual-facts">Where do the runs differ most, before the first response byte or during the rest of the download?</p>
        </>
      )}
    </>
  );
}
