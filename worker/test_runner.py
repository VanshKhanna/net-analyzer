import json
import unittest
from threading import Event
from unittest.mock import Mock, call

from worker.runner import run_sqs_worker


QUEUE_URL = "https://sqs.us-west-2.amazonaws.com/123456789012/runs"
RECEIVE = call.sqs.receive_message(
    QueueUrl=QUEUE_URL, MaxNumberOfMessages=1, WaitTimeSeconds=10
)


def delivery(run_id):
    return {
        "Messages": [
            {
                "Body": json.dumps({"runId": run_id}),
                "ReceiptHandle": f"receipt-{run_id}",
            }
        ]
    }


class RunSqsWorkerTests(unittest.TestCase):
    def test_finishes_one_job_before_polling_for_another(self):
        worker = Mock()
        stop_requested = Event()
        worker.sqs.receive_message.side_effect = [{}, delivery("first"), delivery("second")]

        def process_job(job):
            if job["runId"] == "second":
                stop_requested.set()

        worker.process_job.side_effect = process_job
        run_sqs_worker(worker.sqs, QUEUE_URL, worker.process_job, stop_requested)

        self.assertEqual(
            worker.mock_calls,
            [
                RECEIVE,
                RECEIVE,
                call.process_job({"runId": "first"}),
                call.sqs.delete_message(QueueUrl=QUEUE_URL, ReceiptHandle="receipt-first"),
                RECEIVE,
                call.process_job({"runId": "second"}),
                call.sqs.delete_message(QueueUrl=QUEUE_URL, ReceiptHandle="receipt-second"),
            ],
        )

    def test_unexpected_failure_leaves_the_message_for_redelivery(self):
        sqs = Mock()
        sqs.receive_message.return_value = delivery("first")
        process_job = Mock(side_effect=RuntimeError("result store unavailable"))

        with self.assertRaisesRegex(RuntimeError, "result store unavailable"):
            run_sqs_worker(sqs, QUEUE_URL, process_job, Event())

        sqs.receive_message.assert_called_once()
        sqs.delete_message.assert_not_called()

    def test_shutdown_during_a_poll_leaves_the_delivery_for_redelivery(self):
        sqs = Mock()
        process_job = Mock()
        stop_requested = Event()

        def receive_message(**_):
            stop_requested.set()
            return delivery("first")

        sqs.receive_message.side_effect = receive_message
        run_sqs_worker(sqs, QUEUE_URL, process_job, stop_requested)

        process_job.assert_not_called()
        sqs.delete_message.assert_not_called()
