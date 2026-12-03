"""Durable admission, leases, and result storage for a regional run queue."""

import json
import os
import random
import re
import time
from contextlib import closing
from uuid import uuid4

from boto3 import Session
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.config import Config
from botocore.exceptions import ClientError

from .common import RunFailure, timestamp


CAPACITY = 4
RUN_DEADLINE = 165
LEASE_SECONDS = 65
RESULT_SECONDS = 86400
HOST_RUNS_PER_MINUTE = 12
RUN_ID = re.compile(r"[0-9]{19}-[a-f0-9-]{36}\Z")
SERIALIZER = TypeSerializer()
DESERIALIZER = TypeDeserializer()
SUMMARY_FIELDS = ("runId", "sourceId", "target", "status", "createdAt", "startedAt", "finishedAt", "error")


def attributes(values):
    return {key: SERIALIZER.serialize(value) for key, value in values.items()}


def item(values):
    return {key: DESERIALIZER.deserialize(value) for key, value in values.items()}


def summary(run):
    return {key: run[key] for key in SUMMARY_FIELDS if key in run}


def cancellation_codes(error):
    if error.response["Error"]["Code"] != "TransactionCanceledException":
        raise error
    return [reason.get("Code") for reason in error.response.get("CancellationReasons", [])]


class RunStore:
    def __init__(self, ddb, table, source_id):
        self.ddb = ddb
        self.table = table
        self.source_id = source_id

    def key(self, sk):
        return attributes({"sourceId": self.source_id, "sk": sk})

    def transact(self, actions):
        token = str(uuid4())
        for delay in (0.025, 0.075, 0.20, None):
            try:
                self.ddb.transact_write_items(TransactItems=actions, ClientRequestToken=token)
                return
            except ClientError as error:
                codes = cancellation_codes(error)
                if delay is None or "TransactionConflict" not in codes or "ConditionalCheckFailed" in codes:
                    raise
                time.sleep(delay + random.uniform(0, delay))

    def query(self, prefix, *, limit, newest=False):
        response = self.ddb.query(
            TableName=self.table, ConsistentRead=True, Limit=limit, ScanIndexForward=not newest,
            KeyConditionExpression="sourceId = :source AND begins_with(sk, :prefix)",
            ExpressionAttributeValues=attributes({":source": self.source_id, ":prefix": prefix}),
        )
        return [item(row) for row in response["Items"]]

    def get(self, run_id):
        if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
            return None
        response = self.ddb.get_item(TableName=self.table, Key=self.key("RUN#" + run_id), ConsistentRead=True)
        if "Item" in response:
            run = item(response["Item"])
            if run.get("expiresAt", float("inf")) > time.time():
                return run
        return None

    def active(self):
        runs = (self.get(slot["runId"]) for slot in self.query("SLOT#", limit=CAPACITY))
        return sorted((run for run in runs if run and run["status"] in {"queued", "running"}), key=lambda run: run["runId"])

    def admit(self, target, limits):
        now = time.time_ns()
        epoch = now // 10**9
        run_id = f"{now:019d}-{uuid4()}"
        job = {"runId": run_id, "sourceId": self.source_id, "target": target, "limits": limits, "options": {}}
        run = {
            "sourceId": self.source_id, "sk": "RUN#" + run_id, "runId": run_id,
            "target": {"kind": "preset", "id": target["id"]}, "status": "queued",
            "createdAt": timestamp(now), "deadline": epoch + RUN_DEADLINE,
            "job": json.dumps(job, allow_nan=False),
        }
        occupied = {slot["sk"] for slot in self.query("SLOT#", limit=CAPACITY)}
        for index in range(CAPACITY):
            slot = f"SLOT#{index}"
            if slot in occupied:
                continue
            try:
                self.transact([
                    {"Put": {"TableName": self.table, "Item": attributes({
                        "sourceId": self.source_id, "sk": slot, "runId": run_id,
                    }), "ConditionExpression": "attribute_not_exists(sk)"}},
                    {"Put": {"TableName": self.table, "Item": attributes({**run, "slot": slot}),
                             "ConditionExpression": "attribute_not_exists(sk)"}},
                    {"Update": {
                        "TableName": self.table, "Key": self.key(f"RATE#{target['host']}#{epoch // 60}"),
                        "UpdateExpression": "SET expiresAt = :ttl ADD accepted :one",
                        "ConditionExpression": "attribute_not_exists(accepted) OR accepted < :limit",
                        "ExpressionAttributeValues": attributes({
                            ":ttl": epoch + 120, ":one": 1, ":limit": HOST_RUNS_PER_MINUTE,
                        }),
                    }},
                ])
                return summary(run)
            except ClientError as error:
                codes = cancellation_codes(error)
                if len(codes) == 3 and codes[2] == "ConditionalCheckFailed":
                    raise RunFailure("RATE_LIMITED", "That target is busy. Try again in a minute.") from error
                if codes and codes[0] in {"ConditionalCheckFailed", "TransactionConflict"}:
                    continue
                raise
        return None

    def mark_dispatched(self, run):
        try:
            self.ddb.update_item(
                TableName=self.table, Key=self.key(run["sk"]), UpdateExpression="SET dispatched = :yes",
                ConditionExpression="#status = :queued", ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues=attributes({":yes": True, ":queued": "queued"}),
            )
        except self.ddb.exceptions.ConditionalCheckFailedException:
            pass

    def claim(self, run):
        now = time.time_ns()
        epoch = now // 10**9
        try:
            response = self.ddb.update_item(
                TableName=self.table, Key=self.key(run["sk"]), ReturnValues="ALL_NEW",
                UpdateExpression="SET #status = :running, startedAt = if_not_exists(startedAt, :start), leaseUntil = :lease, attempt = :attempt",
                ConditionExpression="deadline > :now AND (#status = :queued OR (#status = :running AND leaseUntil <= :now))",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues=attributes({
                    ":now": epoch, ":queued": "queued", ":running": "running", ":start": timestamp(now),
                    ":lease": epoch + LEASE_SECONDS, ":attempt": str(uuid4()),
                }),
            )
        except self.ddb.exceptions.ConditionalCheckFailedException:
            return None
        return item(response["Attributes"])

    def complete(self, run, *, result_key=None, error=None):
        now = time.time_ns()
        fields = {
            ":status": "done" if result_key else "failed", ":old": run["status"],
            ":finish": timestamp(now), ":ttl": now // 10**9 + RESULT_SECONDS,
        }
        condition = "#status = :old"
        if run["status"] == "running":
            condition += " AND attempt = :attempt"
            fields[":attempt"] = run["attempt"]
        names = {"#status": "status", "#payload": "resultKey" if result_key else "error"}
        fields[":payload"] = result_key or error
        try:
            self.transact([
                {"Update": {
                    "TableName": self.table, "Key": self.key(run["sk"]),
                    "UpdateExpression": "SET #status = :status, finishedAt = :finish, expiresAt = :ttl, #payload = :payload REMOVE job",
                    "ConditionExpression": condition, "ExpressionAttributeNames": names,
                    "ExpressionAttributeValues": attributes(fields),
                }},
                {"Delete": {
                    "TableName": self.table, "Key": self.key(run["slot"]), "ConditionExpression": "runId = :id",
                    "ExpressionAttributeValues": attributes({":id": run["runId"]}),
                }},
            ])
        except ClientError as failure:
            if "ConditionalCheckFailed" not in cancellation_codes(failure):
                raise


class CloudServices:
    def __init__(self, source_id):
        session = Session()
        config = Config(connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 2, "mode": "standard"})
        self.store = RunStore(session.client("dynamodb", config=config), os.environ["RUNS_TABLE"], source_id)
        self.s3 = session.client("s3", config=config)
        self.sqs = session.client("sqs", config=config.merge(Config(read_timeout=15)))
        self.queue_url = os.environ["RUN_QUEUE_URL"]
        self.bucket = os.environ["RUN_ARTIFACT_BUCKET"]

    def read_result(self, key):
        with closing(self.s3.get_object(Bucket=self.bucket, Key=key)["Body"]) as body:
            return json.load(body)
