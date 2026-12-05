import hashlib
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from infra.site import demo_token


class DemoTokenTests(unittest.TestCase):
    arn = "arn:aws:cloudfront::111122223333:key-value-store/demo"

    def setUp(self):
        self.records = {}
        self.version = 0
        self.conflict_once = False
        self.mutation_versions = []
        aws = patch.object(demo_token, "run_command", side_effect=self.run_aws)
        self.aws = aws.start()
        self.addCleanup(aws.stop)

    def run_aws(self, *args):
        self.assertEqual(args[:2], ("aws", "cloudfront-keyvaluestore"))
        self.assertEqual(args[args.index("--kvs-arn") + 1], self.arn)
        operation = args[2]
        if operation == "describe-key-value-store":
            return json.dumps({"ETag": str(self.version)})
        if operation == "list-keys":
            return json.dumps({"Items": [{"Key": key, "Value": value} for key, value in self.records.items()]})

        etag = args[args.index("--if-match") + 1]
        self.mutation_versions.append(etag)
        if self.conflict_once:
            self.conflict_once = False
            self.version += 1
        if etag != str(self.version):
            raise demo_token.CommandError("An error occurred (PreconditionFailedException).")

        token_id = args[args.index("--key") + 1]
        if operation == "put-key":
            self.records[token_id] = args[args.index("--value") + 1]
        elif operation == "delete-key":
            del self.records[token_id]
        else:
            self.fail(f"Unexpected operation {operation}")
        self.version += 1
        return "{}"

    def run_cli(self, *args):
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            demo_token.main(["--store-arn", self.arn, *args])
        return json.loads(stdout.getvalue())

    def test_creates_reusable_independent_codes_and_stores_only_digests(self):
        first = self.run_cli("create", "--label", "Reviewer A")
        second = self.run_cli("create", "--label", "Reviewer B")
        self.assertNotEqual(first["id"], second["id"])
        for entry in (first, second):
            token_id, secret = entry["code"].split(".")
            self.assertEqual(token_id, entry["id"])
            self.assertEqual(len(secret), 43)
            record = json.loads(self.records[token_id])
            self.assertEqual(set(record), {"label", "createdAt", "digest"})
            self.assertEqual(record["digest"], hashlib.sha256(secret.encode("ascii")).hexdigest())
            self.assertNotIn(secret, repr(self.aws.call_args_list))

        listed = self.run_cli("list")
        self.assertEqual({entry["id"] for entry in listed}, {first["id"], second["id"]})
        self.assertTrue(all(set(entry) == {"id", "label", "createdAt"} for entry in listed))
        self.assertEqual(self.run_cli("revoke", first["id"]), {"revoked": first["id"]})
        self.assertEqual([entry["id"] for entry in self.run_cli("list")], [second["id"]])

    def test_retries_a_conflicting_update_with_a_fresh_store_etag(self):
        self.conflict_once = True
        record = self.run_cli("create", "--label", "Reviewer")
        self.assertEqual(self.mutation_versions, ["0", "1"])
        self.assertEqual(set(self.records), {record["id"]})
