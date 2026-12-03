import json
import time
import unittest
from http.client import HTTPConnection
from threading import Event, Thread

from worker.common import CONTRACTS, RunFailure, read_json

from .api import MAX_OUTSTANDING, RunServer


class RunApiTests(unittest.TestCase):
    def setUp(self):
        self.fixture = read_json(CONTRACTS / "fixtures" / "near-small.json")
        self.source = self.fixture["source"]
        self.targets = read_json(CONTRACTS / "targets.json")
        self.started = Event()
        self.release = Event()

        def measure(source, target):
            if target["id"] != self.fixture["target"]["id"]:
                raise RunFailure("TIMEOUT", "The request exceeded the run deadline.")
            self.started.set()
            if not self.release.wait(5):
                raise RuntimeError("The test did not release the measurement.")
            return self.fixture

        self.server = RunServer(("127.0.0.1", 0), self.source, self.targets, [self.fixture], measure)
        self.addCleanup(self.server.server_close)
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.release.set)

    def request(self, path, body=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=2)
        try:
            if body is None:
                connection.request("GET", path)
            else:
                connection.request("POST", path, json.dumps(body), {"Content-Type": "application/json"})
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def submit(self, target_id):
        return self.request("/api/runs", {"sourceId": self.source["id"], "target": {"kind": "preset", "id": target_id}})

    def terminal_run(self, run_id):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            status, run = self.request(f"/api/runs/{run_id}")
            self.assertEqual(status, 200)
            if run["status"] in {"done", "failed"}:
                return run
            time.sleep(0.01)
        self.fail(f"Run {run_id} did not finish")

    def test_measurement_lifecycle_and_queue_limit(self):
        status, first = self.submit(self.fixture["target"]["id"])
        self.assertEqual((status, first["status"]), (202, "queued"))
        self.assertTrue(self.started.wait(2))
        self.assertEqual(self.request(f"/api/runs/{first['runId']}")[1]["status"], "running")

        for position in range(1, MAX_OUTSTANDING):
            status, queued = self.submit("ap-northeast-1-small")
            self.assertEqual((status, queued["queuePosition"]), (202, position))
        self.assertEqual(self.request(f"/api/runs/{queued['runId']}")[1]["queuePosition"], MAX_OUTSTANDING - 1)
        self.assertEqual(self.request("/api/status"), (200, {
            self.source["id"]: {"capacity": 1, "running": 1, "queued": MAX_OUTSTANDING - 1},
        }))
        status, error = self.submit("ap-northeast-1-small")
        self.assertEqual((status, error["code"]), (429, "QUEUE_FULL"))

        self.release.set()
        done = self.terminal_run(first["runId"])
        self.assertEqual(done, {**self.fixture, "runId": first["runId"], "createdAt": first["createdAt"]})
        failed = self.terminal_run(queued["runId"])
        self.assertEqual((failed["status"], failed["error"]["code"]), ("failed", "TIMEOUT"))
        _, recent = self.request(f"/api/runs?limit={MAX_OUTSTANDING}")
        self.assertEqual([run["status"] for run in recent], ["failed"] * (MAX_OUTSTANDING - 1) + ["done"])
        self.assertNotIn("layers", recent[-1])

    def test_only_accepts_registered_presets_for_the_capture_source(self):
        self.assertEqual(self.request("/api/sources"), (200, [self.source]))
        self.assertEqual(self.request("/api/targets"), (200, self.targets))
        self.assertEqual(self.request("/api/fixtures"), (200, [self.fixture]))
        for source_id, target in [
            (self.source["id"], {"kind": "custom", "url": "https://example.com/"}),
            (self.source["id"], {"kind": "preset", "id": "unknown"}),
            ("unknown", self.fixture["target"]),
        ]:
            status, error = self.request("/api/runs", {"sourceId": source_id, "target": target})
            self.assertEqual((status, error["code"]), (400, "INVALID_URL"))
        self.assertEqual(self.request("/api/runs"), (200, []))
        self.assertEqual(self.request("/api/runs/unknown")[0], 404)
