"""Issue and revoke Net Analyzer reviewer codes through the AWS CLI."""

import argparse
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


SITE_DIR = Path(__file__).resolve().parent
TOKEN_ID = re.compile(r"[a-f0-9]{32}")


class CommandError(Exception):
    pass


def run_command(*arguments):
    try:
        result = subprocess.run(arguments, capture_output=True, text=True, check=False)
    except OSError as error:
        raise CommandError(f"Could not run {arguments[0]}: {error.strerror}") from error
    if result.returncode:
        raise CommandError(result.stderr.strip() or f"{arguments[0]} exited with status {result.returncode}.")
    return result.stdout.strip()


def terraform_store_arn():
    terraform = os.environ.get("TERRAFORM_BIN", "terraform")
    try:
        return run_command(terraform, f"-chdir={SITE_DIR}", "output", "-raw", "demo_token_store_arn")
    except CommandError as error:
        raise CommandError("Could not find the demo token store. Use the deployment's Terraform state or pass --store-arn.") from error


def store_request(arn, operation, *arguments):
    output = run_command(
        "aws", "cloudfront-keyvaluestore", operation, "--kvs-arn", arn,
        "--no-cli-pager", "--output", "json", *arguments,
    )
    return json.loads(output) if output else {}


def change_key(arn, operation, *arguments):
    for remaining_retries in (3, 2, 1, 0):
        etag = store_request(arn, "describe-key-value-store")["ETag"]
        try:
            store_request(arn, operation, "--if-match", etag, *arguments)
            return
        except CommandError as error:
            if remaining_retries == 0 or not any(
                name in str(error) for name in ("PreconditionFailedException", "ConflictException")
            ):
                raise


def create_code(arn, label):
    token_id = secrets.token_hex(16)
    secret = secrets.token_urlsafe(32)
    record = {
        "digest": hashlib.sha256(secret.encode("ascii")).hexdigest(),
        "label": label,
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    change_key(arn, "put-key", "--key", token_id, "--value", json.dumps(record))
    return {"id": token_id, "label": label, "code": f"{token_id}.{secret}"}


def list_codes(arn):
    result = store_request(arn, "list-keys")
    active = []
    for entry in result.get("Items", []):
        record = json.loads(entry["Value"])
        active.append({"id": entry["Key"], "label": record["label"], "createdAt": record["createdAt"]})
    return sorted(active, key=lambda code: (code["createdAt"], code["id"]))


def label_value(value):
    label = value.strip()
    if not label or not label.isprintable() or len(label.encode("utf8")) > 100:
        raise argparse.ArgumentTypeError("Use a printable label of up to 100 bytes.")
    return label


def token_id_value(value):
    if not TOKEN_ID.fullmatch(value):
        raise argparse.ArgumentTypeError("Use the token ID printed by create or list.")
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-arn", help="Use this store ARN instead of reading the Terraform output.")
    commands = parser.add_subparsers(dest="operation", required=True)
    create = commands.add_parser("create", help="Issue a code and display it once.")
    create.add_argument("--label", required=True, type=label_value)
    commands.add_parser("list", help="List active IDs and labels.")
    revoke = commands.add_parser("revoke", help="Revoke one code by ID.")
    revoke.add_argument("id", type=token_id_value)
    args = parser.parse_args(argv)

    try:
        arn = args.store_arn or terraform_store_arn()
        if args.operation == "create":
            result = create_code(arn, args.label)
        elif args.operation == "list":
            result = list_codes(arn)
        else:
            change_key(arn, "delete-key", "--key", args.id)
            result = {"revoked": args.id}
    except (CommandError, ValueError, KeyError) as error:
        parser.exit(1, f"demo-token: {error}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    sys.exit(main())
