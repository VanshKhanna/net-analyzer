"""Resolve a preset to a checked public address before opening a connection."""

import ipaddress
import json
import re
import subprocess
import sys
from urllib.parse import urlsplit, urlunsplit

from .common import RunFailure


DNS_QUERY = """
import json, socket, sys, time
host, port = sys.argv[1:]
start = time.time_ns()
before = time.monotonic_ns()
try:
    addresses = socket.getaddrinfo(host, int(port), type=socket.SOCK_STREAM)
except socket.gaierror:
    sys.exit(1)
print(json.dumps({
    "startNs": start,
    "durationMs": (time.monotonic_ns() - before) / 1e6,
    "addresses": [address[4][0] for address in addresses],
}))
"""

NONPUBLIC_V6 = tuple(map(ipaddress.ip_network, (
    "::/96", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64",
    "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
)))
NONPUBLIC_V4 = ipaddress.ip_network("192.0.0.0/24")


def public_address(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        return False
    if ip.version == 4:
        return ip not in NONPUBLIC_V4
    return (
        ip.ipv4_mapped is None
        and ip.scope_id is None
        and not ip.is_site_local
        and all(ip not in network for network in NONPUBLIC_V6)
    )


def preset_url(url: str) -> tuple[str, str, int]:
    if not url.isascii() or re.search(r"[\x00-\x20\x7f\\]", url):
        raise RunFailure("INVALID_URL", "Invalid character in preset URL.")
    try:
        parsed = urlsplit(url)
        port = parsed.port
        host = parsed.hostname
    except ValueError as error:
        raise RunFailure("INVALID_URL", "Invalid preset URL.") from error

    default_port = {"http": 80, "https": 443}.get(parsed.scheme)
    if (
        default_port is None or not host or parsed.username is not None
        or parsed.fragment or (port is not None and port != default_port)
    ):
        raise RunFailure("INVALID_URL", "Use an HTTP or HTTPS preset on its default port.")

    try:
        host = str(ipaddress.ip_address(host))
    except ValueError:
        labels = host.rstrip(".").split(".")
        if len(host) > 254 or not all(
            re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
            for label in labels
        ):
            raise RunFailure("INVALID_URL", "Invalid host in preset URL.") from None

    if host.rstrip(".").split(".")[-1] in {"example", "invalid", "test", "localhost"}:
        raise RunFailure(
            "TARGET_UNREACHABLE",
            f"Preset host {host} is a placeholder or local name. Provide a live preset registry.",
        )
    authority = f"[{host}]" if ":" in host else host
    return urlunsplit((parsed.scheme, authority, parsed.path, parsed.query, "")), host, default_port


def resolve_preset(preset: dict, timeout: float) -> tuple[dict, dict]:
    url, host, port = preset_url(preset["url"])
    try:
        query = subprocess.run(
            [sys.executable, "-I", "-c", DNS_QUERY, host, str(port)],
            capture_output=True, check=True, timeout=timeout,
        )
    except subprocess.TimeoutExpired as error:
        raise RunFailure("TIMEOUT", "DNS lookup exceeded the run deadline.") from error
    except subprocess.CalledProcessError as error:
        raise RunFailure("TARGET_UNREACHABLE", f"Could not resolve {host}.") from error

    dns = json.loads(query.stdout)
    addresses = dns.pop("addresses")
    if not addresses:
        raise RunFailure("TARGET_UNREACHABLE", f"No addresses for {host}.")
    if not all(public_address(address) for address in addresses):
        raise RunFailure("TARGET_BLOCKED", f"{host} resolves to a non-public address.")

    target = {
        "kind": "preset",
        "id": preset["id"],
        "url": url,
        "host": host,
        "ip": str(ipaddress.ip_address(addresses[0])),
        "port": port,
        "location": preset["location"],
    }
    if "sizeBytes" in preset:
        target["sizeBytes"] = preset["sizeBytes"]
    return target, dns
