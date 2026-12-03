"""Route admitted runs to the regional worker and serve durable results."""

import json
import logging
import time
from threading import Event, Thread

from worker.capture import MAX_BYTES, MAX_SECONDS
from worker.cloud_runs import CloudServices, summary
from worker.verify import resolve_preset


class CloudRuns:
    def __init__(self, source, targets):
        self.aws = CloudServices(source["id"])
        self.store = self.aws.store
        self.targets = {target["id"]: target for target in targets}
        self.stop = Event()
        self.wake = Event()
        self.publisher = Thread(target=self.publish, name="run-dispatcher", daemon=True)
        self.publisher.start()

    def close(self):
        self.stop.set()
        self.wake.set()
        self.publisher.join(timeout=2)

    def submit(self, target_id):
        target, _ = resolve_preset(self.targets[target_id], timeout=2)
        run = self.store.admit(target, {"maxBytes": MAX_BYTES, "maxSeconds": int(MAX_SECONDS)})
        if run:
            self.wake.set()
            logging.info("Admitted run %s for %s at %s", run["runId"], target["host"], target["ip"])
        return run

    def publish(self):
        while not self.stop.is_set():
            try:
                self.dispatch_pending()
            except Exception:
                logging.exception("Could not dispatch pending runs")
            self.wake.wait(5)
            self.wake.clear()

    def dispatch_pending(self):
        for run in self.store.active():
            now = int(time.time())
            if run["deadline"] <= now:
                if run["status"] == "queued" or run["leaseUntil"] <= now:
                    self.store.complete(run, error={"code": "TIMEOUT", "message": "The run expired before completion."})
                continue
            if run["status"] == "queued" and not run.get("dispatched"):
                self.aws.sqs.send_message(
                    QueueUrl=self.aws.queue_url, MessageBody=run["job"],
                    MessageGroupId=run["sourceId"], MessageDeduplicationId=run["runId"],
                )
                self.store.mark_dispatched(run)

    def counts(self):
        active = self.store.active()
        return {"capacity": 1, **{
            status: sum(run["status"] == status for run in active) for status in ("queued", "running")
        }}

    def get_run(self, run_id):
        run = self.store.get(run_id)
        if not run:
            return None
        if run["status"] == "done":
            return self.aws.read_result(run["resultKey"])
        if run["status"] == "queued":
            positions = self.queue_positions()
            if run_id in positions:
                return {**summary(run), "queuePosition": positions[run_id]}
        return summary(run)

    def queue_positions(self):
        queued = (run for run in self.store.active() if run["status"] == "queued")
        return {run["runId"]: position for position, run in enumerate(queued, start=1)}

    def recent(self, limit):
        runs = self.store.query("RUN#", limit=limit, newest=True)
        now = time.time()
        return [summary(run) for run in runs if run.get("expiresAt", float("inf")) > now]
