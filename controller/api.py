"""Serve the run API with one measurement at a time on this host."""

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.parse import parse_qs
from uuid import uuid4

from worker.common import RunFailure, timestamp


MAX_OUTSTANDING = 4
RECENT_RUNS = 50
SUMMARY_FIELDS = (
    "runId", "sourceId", "target", "status", "queuePosition", "createdAt",
    "startedAt", "finishedAt", "error",
)


class LocalRuns:
    def __init__(self, source, targets, measure):
        self.source = source
        self.targets = targets
        self.measure = measure
        self.runs = {}
        self.lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=1)
    def close(self):
        self.executor.shutdown(cancel_futures=True)

    def counts(self):
        with self.lock:
            return {
                "capacity": 1,
                "running": sum(run["status"] == "running" for run in self.runs.values()),
                "queued": sum(run["status"] == "queued" for run in self.runs.values()),
            }

    def submit(self, target_id):
        with self.lock:
            queued = sum(run["status"] == "queued" for run in self.runs.values())
            running = sum(run["status"] == "running" for run in self.runs.values())
            if queued + running >= MAX_OUTSTANDING:
                return None
            run_id = str(uuid4())
            run = {
                "runId": run_id, "sourceId": self.source["id"],
                "target": {"kind": "preset", "id": target_id},
                "status": "queued", "createdAt": timestamp(time.time_ns()),
            }
            self.runs[run_id] = run
            self.executor.submit(self.execute, run, self.targets[target_id])
            return {**run, "queuePosition": queued + 1}

    def execute(self, run, preset):
        run_id = run["runId"]
        running = {**run, "status": "running", "startedAt": timestamp(time.time_ns())}
        with self.lock:
            self.runs[run_id] = running

        error = None
        try:
            result = self.measure(self.source, preset)
            # The standalone worker assigns its own capture ID. Keep the API identity.
            details = {**result, "runId": run_id, "createdAt": run["createdAt"]}
        except RunFailure as failure:
            error = {"code": failure.code, "message": str(failure)}
        except Exception:
            logging.exception("Measurement failed for run %s", run_id)
            error = {"code": "INTERNAL", "message": "The measurement could not be completed."}

        if error is not None:
            details = {**running, "status": "failed", "error": error, "finishedAt": timestamp(time.time_ns())}
        with self.lock:
            self.runs[run_id] = details
            finished = [key for key, current in self.runs.items() if current["status"] in {"done", "failed"}]
            for key in finished[:-RECENT_RUNS]:
                del self.runs[key]

    def get_run(self, run_id):
        with self.lock:
            return dict(self.details_with_queue_positions()).get(run_id)

    def recent(self, limit):
        with self.lock:
            runs = list(self.details_with_queue_positions())
        return [{key: run[key] for key in SUMMARY_FIELDS if key in run} for _, run in runs[-limit:][::-1]]

    def details_with_queue_positions(self):
        position = 0
        for run_id, run in self.runs.items():
            if run["status"] == "queued":
                position += 1
                run = {**run, "queuePosition": position}
            yield run_id, run


class RunServer(ThreadingHTTPServer):
    def __init__(self, address, source, targets, fixtures, measure=None, *, runs=None, live_enabled=True):
        self.source = source
        self.targets = {target["id"]: target for target in targets}
        self.fixtures = fixtures
        self.runs = runs if runs is not None else LocalRuns(source, self.targets, measure)
        self.live_enabled = live_enabled
        super().__init__(address, RunHandler)

    def server_close(self):
        super().server_close()
        self.runs.close()


class RunHandler(BaseHTTPRequestHandler):
    timeout = 10

    def send_json(self, status, payload):
        data = json.dumps(payload, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def error(self, status, message, code="INVALID_URL"):
        self.send_json(status, {"code": code, "message": message})

    def do_GET(self):
        path, _, query = self.path.partition("?")
        server = self.server
        runs = server.runs
        if path == "/healthz":
            self.send_json(200, {"ok": True})
        elif path == "/api/sources":
            self.send_json(200, [server.source] if server.live_enabled else [])
        elif path == "/api/targets":
            self.send_json(200, list(server.targets.values()) if server.live_enabled else [])
        elif path == "/api/fixtures":
            self.send_json(200, server.fixtures)
        elif path == "/api/status":
            self.run_response(lambda: {server.source["id"]: runs.counts()})
        elif path == "/api/runs":
            try:
                limit = int(parse_qs(query, keep_blank_values=True).get("limit", ["20"])[0])
                if not 1 <= limit <= RECENT_RUNS:
                    raise ValueError
            except ValueError:
                self.error(400, f"Limit must be an integer from 1 to {RECENT_RUNS}.")
                return
            self.run_response(lambda: runs.recent(limit))
        elif path.startswith("/api/runs/"):
            self.run_response(lambda: runs.get_run(path.removeprefix("/api/runs/")))
        else:
            self.error(404, "Endpoint not found.")

    def run_response(self, read):
        try:
            payload = read()
        except Exception:
            logging.exception("Could not read run state")
            self.error(503, "The run service is temporarily unavailable.", "INTERNAL")
            return
        if payload is None:
            self.error(404, "Run not found. It may have expired.")
        else:
            self.send_json(200, payload)

    def do_POST(self):
        if self.path != "/api/runs":
            self.error(404, "Endpoint not found.")
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 4096:
                raise ValueError
            request = json.loads(self.rfile.read(size))
        except (ValueError, RecursionError):
            self.error(400, "Send a JSON run request of up to 4096 bytes.")
            return

        server = self.server
        if not server.live_enabled:
            self.error(503, "Live runs are paused. Demo data is available.", "INTERNAL")
            return
        if not isinstance(request, dict) or request.get("sourceId") != server.source["id"]:
            self.error(400, "Select an available source.")
            return
        target = request.get("target")
        target_id = target.get("id") if isinstance(target, dict) else None
        if not isinstance(target_id, str) or target.get("kind") != "preset" or target_id not in server.targets:
            self.error(400, "Select a registered preset target.")
            return

        try:
            run = server.runs.submit(target_id)
        except RunFailure as failure:
            status = {"RATE_LIMITED": 429, "TARGET_BLOCKED": 403}.get(failure.code, 400)
            self.error(status, str(failure), failure.code)
            return
        except Exception:
            logging.exception("Could not submit run")
            self.error(503, "The run service is temporarily unavailable.", "INTERNAL")
            return
        if run is None:
            self.error(429, "The run queue is full. Try again when a run finishes.", "QUEUE_FULL")
        else:
            self.send_json(202, run)
