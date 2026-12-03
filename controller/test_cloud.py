"""Exercise the hosted API and serial worker using local AWS emulation."""

import json
import os
import time
import unittest
from http.client import HTTPConnection
from importlib.util import find_spec
from threading import Thread
from unittest.mock import patch

from worker.common import CONTRACTS, read_json, write_json

from .api import RunServer


@unittest.skipUnless(find_spec("moto"), "Install moto with DynamoDB, SQS, and S3 support for this test.")
class CloudRunApiTests(unittest.TestCase):
    def setUp(self):
        from boto3 import Session
        from moto import mock_aws

        from worker.cloud_runs import CloudServices

        from .cloud import CloudRuns

        aws_mock = mock_aws()
        aws_mock.start()
        self.addCleanup(aws_mock.stop)
        session = Session(region_name="us-west-2")
        session.client("dynamodb").create_table(
            TableName="test-runs", BillingMode="PAY_PER_REQUEST",
            KeySchema=[{"AttributeName": "sourceId", "KeyType": "HASH"}, {"AttributeName": "sk", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": "sourceId", "AttributeType": "S"}, {"AttributeName": "sk", "AttributeType": "S"}],
        )
        self.queue = session.client("sqs").create_queue(QueueName="test-runs.fifo", Attributes={"FifoQueue": "true"})["QueueUrl"]
        self.bucket = "network-analyzer-test-artifacts"
        session.client("s3").create_bucket(Bucket=self.bucket, CreateBucketConfiguration={"LocationConstraint": "us-west-2"})
        environment = patch.dict(os.environ, {
            "AWS_DEFAULT_REGION": "us-west-2", "RUNS_TABLE": "test-runs",
            "RUN_QUEUE_URL": self.queue, "RUN_ARTIFACT_BUCKET": self.bucket,
        })
        environment.start()
        self.addCleanup(environment.stop)
        self.fixture = read_json(CONTRACTS / "fixtures" / "near-small.json")
        self.source = self.fixture["source"]
        self.targets = read_json(CONTRACTS / "targets.json")
        target_lookup = patch("controller.cloud.resolve_preset", return_value=(self.fixture["resolvedTarget"], {}))
        target_lookup.start()
        self.addCleanup(target_lookup.stop)
        self.worker = CloudServices(self.source["id"])
        self.server = RunServer(("127.0.0.1", 0), self.source, self.targets, [self.fixture],
                                runs=CloudRuns(self.source, self.targets))
        self.addCleanup(self.server.server_close)
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path, body=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            if body is None:
                connection.request("GET", path)
            else:
                connection.request("POST", path, json.dumps(body), {"Content-Type": "application/json"})
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_queued_job_publishes_and_worker_serves_result_once(self):
        from worker.cloud_worker import process

        target = self.fixture["target"]
        request = {"sourceId": self.source["id"], "target": target}
        self.assertEqual(self.request("/healthz"), (200, {"ok": True}))
        accepted = [self.request("/api/runs", request) for _ in range(4)]
        self.assertEqual([status for status, _ in accepted], [202] * 4)
        self.assertEqual(self.request("/api/runs", request)[0], 429)
        self.assertEqual(self.request("/api/status")[1][self.source["id"]]["queued"], 4)

        deadline = time.monotonic() + 5
        messages = []
        while not messages and time.monotonic() < deadline:
            messages = self.worker.sqs.receive_message(QueueUrl=self.queue, WaitTimeSeconds=1).get("Messages", [])
        self.assertEqual(len(messages), 1)
        delivery = json.loads(messages[0]["Body"])
        self.assertEqual(delivery["runId"], accepted[0][1]["runId"])

        def capture(_source, _preset, directory, _interface, **_limits):
            (directory / "capture.pcap").write_bytes(b"test capture")
            write_json(directory / "result.json", self.fixture)
            return directory

        targets = {preset["id"]: preset for preset in self.targets}
        with patch("worker.cloud_worker.capture_run", side_effect=capture) as measure, \
                patch("worker.cloud_worker.analyze_run", side_effect=lambda directory: directory / "result.json"):
            process(self.worker, self.source, targets, "eth1", delivery)
            process(self.worker, self.source, targets, "eth1", delivery)
            self.assertEqual(measure.call_count, 1)

        run_id = delivery["runId"]
        status, result = self.request(f"/api/runs/{run_id}")
        self.assertEqual((status, result["status"], result["runId"]), (200, "done", run_id))
        self.assertEqual(result["layers"], self.fixture["layers"])
        self.assertEqual(self.request("/api/runs", request)[0], 202)
        stored = self.worker.store.get(run_id)
        self.assertTrue(stored["resultKey"].endswith("/result.json"))
        self.assertNotIn("job", stored)
