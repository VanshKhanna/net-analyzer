"""Capture one bounded request and publish its replay inputs together."""

import ipaddress
import math
import os
import re
import selectors
import signal
import socket
import subprocess
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import pycurl

from .common import RunFailure, contract_validator, write_json
from .verify import resolve_preset


MAX_BYTES = 50_000_000
MAX_SECONDS = 30.0
MAX_PCAP_BYTES = 16 * 1024 * 1024
SNAPLEN = 160
# Classic pcap has a 24-byte file header and a 16-byte header per record.
PACKET_LIMIT = (MAX_PCAP_BYTES - 24) // (SNAPLEN + 16)
REDIRECT_STATUSES = {300, 301, 302, 303, 305, 307, 308}
HTTP_VERSIONS = {
    pycurl.CURL_HTTP_VERSION_1_0: "1.0",
    pycurl.CURL_HTTP_VERSION_1_1: "1.1",
    pycurl.CURL_HTTP_VERSION_2_0: "2",
}


@dataclass
class CaptureStats:
    dropped: int | None = None


def remaining(deadline: float) -> float:
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise RunFailure("TIMEOUT", "Run deadline exceeded.")
    return seconds


def await_tcpdump(process: subprocess.Popen, timeout: float, messages: bytearray) -> None:
    deadline = time.monotonic() + timeout
    with selectors.DefaultSelector() as selector:
        selector.register(process.stderr, selectors.EVENT_READ)
        while b"listening on " not in messages:
            wait = deadline - time.monotonic()
            if wait <= 0 or not selector.select(wait):
                raise RunFailure("CAPTURE_FAILED", "Timed out waiting for tcpdump to start.")
            chunk = os.read(process.stderr.fileno(), 4096)
            if not chunk:
                detail = messages.decode(errors="replace").strip()
                raise RunFailure("CAPTURE_FAILED", detail or "tcpdump exited before it was ready.")
            messages.extend(chunk)


@contextmanager
def packet_capture(
    path: Path, interface: str, target: dict, local_port: int, deadline: float,
):
    budget = remaining(deadline)
    packet_filter = f"tcp and host {target['ip']} and port {target['port']} and port {local_port}"
    with path.open("xb") as pcap:
        try:
            process = subprocess.Popen(
                ["tcpdump", "-i", interface, "-n", "-p", "--immediate-mode", "-U",
                 "-s", str(SNAPLEN), "-c", str(PACKET_LIMIT), "-w", "-", packet_filter],
                stdin=subprocess.DEVNULL, stdout=pcap, stderr=subprocess.PIPE,
                env={**os.environ, "LC_ALL": "C"}, start_new_session=True,
            )
        except OSError as error:
            raise RunFailure("CAPTURE_FAILED", f"Could not start tcpdump: {error}") from error

        messages = bytearray()
        stats = CaptureStats()
        stopped = False
        try:
            await_tcpdump(process, min(budget, 5), messages)
            yield stats
        finally:
            if process.poll() is None:
                process.send_signal(signal.SIGINT)
                stopped = True
            try:
                _, end_messages = process.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                _, end_messages = process.communicate()
            messages.extend(end_messages)

        if process.returncode != 0:
            detail = messages.decode(errors="replace").strip()
            raise RunFailure("CAPTURE_FAILED", detail or "tcpdump did not exit cleanly.")
        count = re.search(rb"(\d+) packets? captured", messages)
        if not stopped or (count and int(count[1]) >= PACKET_LIMIT):
            raise RunFailure("CAPTURE_FAILED", "tcpdump exited before the run ended or reached its packet limit.")
        if not 24 < path.stat().st_size <= MAX_PCAP_BYTES:
            raise RunFailure("CAPTURE_FAILED", "Packet capture was empty or exceeded its file limit.")
        dropped = re.search(rb"(\d+) packets? dropped by kernel", messages)
        if dropped:
            stats.dropped = int(dropped[1])


def request(
    target: dict, client_socket: socket.socket, max_bytes: int, deadline: float,
) -> dict:
    ip = ipaddress.ip_address(target["ip"])
    scheme = target["url"].split(":", 1)[0]
    bytes_received = 0
    exceeded_size = False
    redirect = False
    tls_version = None
    local_port = client_socket.getsockname()[1]

    def open_socket(purpose, address):
        if (
            purpose != pycurl.SOCKTYPE_IPCXN or client_socket.fileno() == -1
            or address.family != client_socket.family
            or ipaddress.ip_address(address.addr[0]) != ip
            or address.addr[1] != target["port"]
        ):
            return pycurl.SOCKET_BAD
        # libcurl takes ownership. A second connection attempt is rejected.
        return client_socket.detach()

    def discard_body(data):
        nonlocal bytes_received, exceeded_size
        bytes_received += len(data)
        if bytes_received > max_bytes:
            exceeded_size = True
            return 0
        return len(data)

    def inspect_status(line):
        nonlocal redirect
        status = re.match(rb"HTTP/\S+ (\d{3})(?:\s|$)", line)
        if status and int(status[1]) in REDIRECT_STATUSES:
            redirect = True
            return 0
        return len(line)

    def inspect_tls(kind, data):
        nonlocal tls_version
        if kind == pycurl.INFOTYPE_TEXT:
            version = re.match(rb"SSL connection using TLSv(1(?:\.\d+)?)\b", data)
            if version:
                tls_version = "TLS " + version[1].decode("ascii")

    with pycurl.Curl() as curl:
        curl.setopt(pycurl.URL, target["url"])
        curl.setopt(pycurl.OPENSOCKETFUNCTION, open_socket)
        if target["host"] != str(ip):
            address = f"[{ip}]" if ip.version == 6 else str(ip)
            curl.setopt(pycurl.RESOLVE, [f"{target['host']}:{target['port']}:{address}"])
        curl.setopt(pycurl.PROXY, "")
        curl.setopt(pycurl.FOLLOWLOCATION, False)
        http_version = (
            pycurl.CURL_HTTP_VERSION_2TLS
            if pycurl.version_info()[4] & pycurl.VERSION_HTTP2
            else pycurl.CURL_HTTP_VERSION_1_1
        )
        curl.setopt(pycurl.HTTP_VERSION, http_version)
        curl.setopt(pycurl.SSL_VERIFYPEER, True)
        curl.setopt(pycurl.SSL_VERIFYHOST, 2)
        curl.setopt(pycurl.SSL_SESSIONID_CACHE, False)
        curl.setopt(pycurl.USERAGENT, "NetAnalyzer/0.1")
        curl.setopt(pycurl.NOSIGNAL, True)
        curl.setopt(pycurl.MAXFILESIZE_LARGE, max_bytes)
        curl.setopt(pycurl.WRITEFUNCTION, discard_body)
        curl.setopt(pycurl.HEADERFUNCTION, inspect_status)
        if scheme == "https":
            curl.setopt(pycurl.VERBOSE, True)
            curl.setopt(pycurl.DEBUGFUNCTION, inspect_tls)
        curl.setopt(pycurl.TIMEOUT_MS, max(1, int(remaining(deadline) * 1000)))

        start_ns = time.time_ns()
        try:
            curl.perform()
        except pycurl.error as error:
            code = error.args[0]
            if redirect:
                raise RunFailure("REDIRECT", "The preset returned a redirect.") from error
            if exceeded_size or code == pycurl.E_FILESIZE_EXCEEDED:
                raise RunFailure("TOO_LARGE", f"The response exceeded {max_bytes} bytes.") from error
            if code == pycurl.E_OPERATION_TIMEDOUT:
                raise RunFailure("TIMEOUT", "The request exceeded the run deadline.") from error
            raise RunFailure("TARGET_UNREACHABLE", f"The request failed: {error.args[1]}") from error

        if (
            ipaddress.ip_address(curl.getinfo(pycurl.PRIMARY_IP)) != ip
            or curl.getinfo(pycurl.LOCAL_PORT) != local_port
        ):
            raise RunFailure("CAPTURE_FAILED", "The request did not use the reserved socket.")
        return {
            "startNs": start_ns,
            "localIp": curl.getinfo(pycurl.LOCAL_IP),
            "localPort": local_port,
            "httpVersion": HTTP_VERSIONS[curl.getinfo(pycurl.INFO_HTTP_VERSION)],
            "status": curl.getinfo(pycurl.RESPONSE_CODE),
            "tlsVersion": tls_version,
            "bytes": bytes_received,
            "timingsMs": {
                "lookup": curl.getinfo(pycurl.NAMELOOKUP_TIME_T) / 1000,
                "connect": curl.getinfo(pycurl.CONNECT_TIME_T) / 1000,
                "tls": curl.getinfo(pycurl.APPCONNECT_TIME_T) / 1000 if scheme == "https" else None,
                "send": curl.getinfo(pycurl.PRETRANSFER_TIME_T) / 1000,
                "firstByte": curl.getinfo(pycurl.STARTTRANSFER_TIME_T) / 1000,
                "total": curl.getinfo(pycurl.TOTAL_TIME_T) / 1000,
            },
        }


def capture_run(
    source: dict, preset: dict, out: Path, interface: str,
    *, max_bytes: int = MAX_BYTES, max_seconds: float = MAX_SECONDS,
) -> Path:
    if not 0 < max_bytes <= MAX_BYTES:
        raise ValueError(f"max-bytes must be between 1 and {MAX_BYTES}.")
    if not math.isfinite(max_seconds) or not 0 < max_seconds <= MAX_SECONDS:
        raise ValueError(f"max-seconds must be positive and at most {MAX_SECONDS:g}.")

    source_error = next(contract_validator("sourceRegion").iter_errors(source), None)
    if source_error:
        raise ValueError(f"Invalid source at {source_error.json_path}: {source_error.message}")

    run_id = str(uuid4())
    started_at = time.time_ns()
    deadline = time.monotonic() + max_seconds
    target, dns = resolve_preset(preset, remaining(deadline))
    target_error = next(contract_validator("resolvedTarget").iter_errors(target), None)
    if target_error:
        raise ValueError(f"Invalid preset target at {target_error.json_path}: {target_error.message}")
    ipv6 = ipaddress.ip_address(target["ip"]).version == 6
    family, bind_address = (socket.AF_INET6, "::") if ipv6 else (socket.AF_INET, "0.0.0.0")
    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out, prefix=".capture-") as working:
        # Publish the directory only after both files have been written.
        stage = Path(working) / "run"
        stage.mkdir(mode=0o700)
        with socket.socket(family, socket.SOCK_STREAM) as client_socket:
            client_socket.bind((bind_address, 0))
            with packet_capture(
                stage / "capture.pcap", interface, target, client_socket.getsockname()[1], deadline,
            ) as stats:
                transfer = request(target, client_socket, max_bytes, deadline)

        write_json(stage / "capture.json", {
            "version": 1,
            "runId": run_id,
            "startNs": started_at,
            "finishNs": time.time_ns(),
            "source": source,
            "resolvedTarget": target,
            "dns": dns,
            "request": transfer,
            "capture": {"interface": interface, "snaplen": SNAPLEN, "dropped": stats.dropped},
        })
        destination = out / run_id
        stage.rename(destination)
    return destination
