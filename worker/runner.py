"""Consume a regional queue with one in-flight job per worker task."""

import json
from collections.abc import Callable
from threading import Event


def run_sqs_worker(
    sqs,
    queue_url: str,
    process_job: Callable[[dict[str, object]], None],
    stop_requested: Event,
) -> None:
    """Run one loop per ECS task with a synchronous job processor.

    The processor receives the JSON Job from contracts/types.ts. It returns
    after the request and capture have stopped and the terminal result is
    durable. It must handle SQS redelivery idempotently using runId.

    Expected measurement failures are terminal results. Unexpected failures
    propagate so the task can restart and SQS can redeliver the message.
    The caller should set stop_requested on SIGTERM to drain the task.
    """
    while not stop_requested.is_set():
        response = sqs.receive_message(
            QueueUrl=queue_url,
            MaxNumberOfMessages=1,
            WaitTimeSeconds=10,
        )
        if stop_requested.is_set():
            return

        messages = response.get("Messages", [])
        if not messages:
            continue

        (message,) = messages
        receipt_handle = message["ReceiptHandle"]
        job = json.loads(message["Body"])
        if not isinstance(job, dict):
            raise ValueError("Expected a Job object in the SQS message body")

        process_job(job)
        sqs.delete_message(QueueUrl=queue_url, ReceiptHandle=receipt_handle)
