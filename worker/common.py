"""Files and errors shared by the measurement commands."""

import json
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile


CONTRACTS = Path(__file__).resolve().parents[1] / "contracts"


class RunFailure(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def read_json(path: Path):
    with path.open(encoding="utf-8") as file:
        return json.load(file)


def registry_entry(path: Path, item_id: str, kind: str) -> dict:
    entries = read_json(path)
    if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
        raise ValueError(f"{path} must contain a JSON array of {kind} presets.")
    matches = [entry for entry in entries if entry.get("id") == item_id]
    if not matches:
        available = ", ".join(str(entry.get("id")) for entry in entries)
        raise ValueError(f"Unknown {kind} ID {item_id!r}. Available IDs: {available}.")
    if len(matches) > 1:
        raise ValueError(f"{path} contains multiple entries for {kind} ID {item_id!r}.")
    return matches[0]


def write_json(path: Path, data: dict) -> None:
    with NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, delete=False
    ) as file:
        temporary = Path(file.name)
        try:
            json.dump(data, file, indent=2, allow_nan=False)
            file.write("\n")
            file.flush()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def timestamp(epoch_ns: int) -> str:
    return datetime.fromtimestamp(epoch_ns / 1e9, timezone.utc).isoformat(
        timespec="milliseconds"
    )


@lru_cache(maxsize=3)
def contract_validator(definition: str | None = None):
    from jsonschema import Draft202012Validator

    schema = read_json(CONTRACTS / "run-result.schema.json")
    if definition:
        schema = {"$ref": f"#/$defs/{definition}", "$defs": schema["$defs"]}
    return Draft202012Validator(schema, format_checker=Draft202012Validator.FORMAT_CHECKER)
