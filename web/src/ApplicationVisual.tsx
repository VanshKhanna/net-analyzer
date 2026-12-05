import { formatDuration } from "./results";
import { Slot } from "./Slot";
import { Timeline } from "./Timeline";
import type { TimelineProps } from "./Timeline";

const slots = ["A", "B"] as const;

const setupSteps = [
  { key: "dns", label: "DNS lookup", description: "Finds the server’s IP address." },
  { key: "tcpConnect", label: "TCP connection", description: "Opens a connection to the server." },
  { key: "tlsHandshake", label: "TLS handshake", description: "Sets up encryption for the HTTP exchange." },
] as const;

export function ApplicationVisual({ runs, labels, selectedEvent }: TimelineProps) {
  return (
    <>
      <div className="http-exchange">
        <div>
          <h3>Client → Server</h3>
          <p>An HTTP <code>GET</code> asks the server for the file.</p>
        </div>
        <div>
          <h3>Server → Client</h3>
          <p>The status code tells you the result. The response body carries the data.</p>
          <ul className="http-responses" aria-label="HTTP responses">
            {runs.map((run, index) => {
              const { status, bytes } = run.layers.application;
              const slot = slots[index];
              return (
                <li key={slot}>
                  <Slot slot={slot} /> <code>{status === 200 ? "200 OK" : status}</code> {bytes.value.toLocaleString("en-US")} bytes received
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <Timeline runs={runs} labels={labels} selectedEvent={selectedEvent} application />

      <details className="request-setup">
        <summary>Getting ready to send the request</summary>
        <table className="layer-metrics" aria-label="Connection setup times">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Run A</th>
              <th scope="col">Run B</th>
            </tr>
          </thead>
          <tbody>
            {setupSteps.map(({ key, label, description }) => (
              <tr key={key}>
                <th scope="row">{label}<div className="setup-description">{description}</div></th>
                {runs.map((run, index) => {
                  const phase = run.layers.application.phases[key];
                  return <td key={slots[index]}>{phase ? formatDuration(phase.value) : "Unavailable"}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
