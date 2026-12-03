"""Turn a saved capture into the public RunResult document."""

import math
from pathlib import Path

import dpkt

from .common import RunFailure, contract_validator, read_json, timestamp, write_json
from .packets import (
    count_retransmits,
    delivery_rounds,
    find_handshake,
    read_flow,
    segment_totals,
)


def metric(value, unit, inferred=False, note=None):
    if value is None:
        return None
    result = {"value": round(value, 3), "unit": unit, "source": "inferred" if inferred else "measured"}
    if note:
        result["note"] = note
    return result


def event(t, layer, kind, label, *, duration=None, detail=None):
    result = {"t": round(t, 3), "layer": layer, "kind": kind, "label": label}
    if duration is not None:
        result["dur"] = duration["value"]
    if detail is not None:
        result["detail"] = detail
    return result


def application_layer(capture: dict) -> tuple[dict, list[dict]]:
    request = capture["request"]
    timings = request["timingsMs"]
    dns = capture["dns"]
    lookup, connect, tls = timings["lookup"], timings["connect"], timings["tls"]
    send, first_byte, total = timings["send"], timings["firstByte"], timings["total"]
    phases = {
        "dns": metric(dns["durationMs"], "ms"),
        "tcpConnect": metric(max(0, connect - lookup), "ms"),
        "tlsHandshake": metric(max(0, tls - connect), "ms") if tls is not None else None,
        "serverWait": metric(max(0, first_byte - send), "ms"),
        "transfer": metric(max(0, total - first_byte), "ms"),
        "total": metric(dns["durationMs"] + total, "ms", note="DNS lookup and request elapsed time."),
    }
    start = capture["startNs"]
    request_t = max(0, (request["startNs"] - start) / 1e6)
    dns_t = max(0, (dns["startNs"] - start) / 1e6)
    timeline = [
        event(dns_t, "application", "DNS", "DNS lookup", duration=phases["dns"]),
        event(request_t + send, "application", "ResponseWait", "Waiting for the first byte",
              duration=phases["serverWait"]),
        event(request_t + first_byte, "application", "FirstByte", "First response byte"),
        event(request_t + first_byte, "application", "Transfer", "Receive response body",
              duration=phases["transfer"]),
        event(request_t + total, "application", "Complete", "Response complete"),
    ]
    if tls is not None:
        timeline.append(event(
            request_t + connect, "application", "TLSHandshake", "TLS handshake",
            duration=phases["tlsHandshake"],
        ))
    return {
        "httpVersion": request["httpVersion"],
        "status": request["status"],
        "tlsVersion": request["tlsVersion"],
        "bytes": metric(request["bytes"], "bytes"),
        "phases": phases,
    }, timeline


def packet_layers(packets, dropped) -> tuple[dict, dict, list[dict], bool]:
    syn, syn_ack, repeated = find_handshake(packets)
    handshake_time = syn_ack.t - syn.t if syn and syn_ack else None
    rtt = handshake_time if not repeated and handshake_time is not None else None
    segments, headers, merged = segment_totals(packets, syn, syn_ack)
    flow_complete = dropped == 0 and syn is not None and syn_ack is not None
    rounds, window_closed = delivery_rounds(packets, rtt, syn_ack) if flow_complete and rtt else ([], False)
    retransmits = count_retransmits(packets, syn, syn_ack) if flow_complete and not merged else None
    transport = {
        "handshake": metric(handshake_time, "ms", note="Elapsed from the first SYN to its SYN-ACK."),
        "rtt": metric(rtt, "ms", note="SYN to SYN-ACK on the worker capture clock."),
        "mss": metric(syn.mss if syn else None, "bytes", note="Advertised by the client."),
        "windowScale": metric(
            syn.scale if syn and syn_ack and syn_ack.scale is not None else None,
            "count", note="Client window scale exponent.",
        ),
        "segments": metric(
            segments if flow_complete else None, "count", inferred=merged,
            note="Estimated from the MSS where offload coalesced packets." if merged else None,
        ),
        "retransmits": metric(
            retransmits, "count", inferred=True, note="Observed overlapping TCP data sequence ranges.",
        ),
        "rounds": rounds,
    }

    outbound = sum(packet.outbound for packet in packets)
    inbound = len(packets) - outbound
    first_inbound = syn_ack or next((packet for packet in packets if not packet.outbound), None)
    ttl = first_inbound.ttl if first_inbound else None
    initial_ttl = next((initial for initial in (32, 64, 128, 255) if ttl and initial >= ttl), None)
    network = {
        "packetsSent": metric(outbound, "count", note="Packets observed at the worker."),
        "packetsReceived": metric(inbound, "count", note="Packets observed at the worker."),
        "headerOverheadPct": metric(
            100 * headers / (headers + sum(packet.payload for packet in packets)) if flow_complete else None,
            "pct", inferred=True, note="Share of IP and TCP bytes used by their headers.",
        ),
        "ttl": metric(ttl, "count"),
        "inferredHops": metric(
            initial_ttl - ttl if initial_ttl else None, "count", inferred=True,
            note=f"Assumes an initial hop limit of {initial_ttl}.",
        ),
        "groMerged": merged,
    }

    timeline = []
    if syn:
        timeline.append(event(syn.t, "transport", "SYN", "TCP SYN sent"))
    if syn_ack:
        timeline.extend([
            event(syn.t, "transport", "TCPHandshake", "TCP handshake", duration=transport["handshake"]),
            event(syn_ack.t, "transport", "SYNACK", "TCP SYN-ACK received"),
        ])
    if first_inbound:
        timeline.append(event(
            first_inbound.t, "network", f"IPv{first_inbound.ip_version}Packet",
            f"IPv{first_inbound.ip_version} packet received", detail={"ttl": ttl},
        ))
    return transport, network, timeline, window_closed


def physical_layer(start: dict, end: dict, rtt) -> dict:
    start_lat, end_lat = map(math.radians, (start["lat"], end["lat"]))
    delta_lon = math.radians(end["lon"] - start["lon"])
    haversine = (
        math.sin((end_lat - start_lat) / 2)**2
        + math.cos(start_lat) * math.cos(end_lat) * math.sin(delta_lon / 2)**2
    )
    distance = 2 * 6371.0088 * math.asin(math.sqrt(min(1.0, haversine)))
    min_rtt = 2 * distance / 299.792458
    return {
        "distanceKm": metric(distance, "km", inferred=True, note="Great-circle distance between registry locations."),
        "minRtt": metric(min_rtt, "ms", inferred=True, note="Vacuum light-speed round trip over that distance."),
        "measuredRtt": rtt,
        "pctOfPhysics": metric(
            rtt["value"] / min_rtt * 100 if rtt is not None and min_rtt else None,
            "pct", inferred=True,
        ),
        "serialization": None,
    }


def explain(layers: dict, window_closed: bool, dropped: int | None) -> tuple[str, list[dict]]:
    application = layers["application"]
    phases = application["phases"]
    transport, network, physical = (layers[name] for name in ("transport", "network", "physical"))
    transfer = phases["transfer"]["value"]
    first_byte = max(0, phases["total"]["value"] - transfer)
    rtt = transport["rtt"]

    if window_closed:
        regime, summary = "window", "The client's TCP receive window reached zero while data was still arriving."
    elif transfer > first_byte:
        regime, summary = "bandwidth", f"Receiving the response body took {transfer:g} ms, the largest part of the run."
    elif rtt is not None and rtt["value"] >= 100:
        regime, summary = "latency", f"A TCP round trip took {rtt['value']:g} ms and the first byte took {first_byte:g} ms."
    else:
        regime, summary = "baseline", f"The first byte arrived in {first_byte:g} ms and the body took {transfer:g} ms."

    tcp_text = f"The SYN round trip took {rtt['value']:g} ms." if rtt else "The capture did not yield an unambiguous TCP RTT."
    if transport["rounds"]:
        tcp_text += " Round counts use TCP acknowledgments and bytes observed at the worker."
    network_text = (
        f"The worker captured {network['packetsSent']['value']} outbound and "
        f"{network['packetsReceived']['value']} inbound packets."
    )
    if network["groMerged"]:
        network_text += " Network offload combined some segments before capture."
    if dropped:
        network_text += f" The capture kernel reported {dropped} dropped packets."
    return regime, [
        {"layer": "summary", "text": summary},
        {"layer": "application", "text": f"Received {application['bytes']['value']:,} bytes in an HTTP {application['status']} response."},
        {"layer": "transport", "text": tcp_text},
        {"layer": "network", "text": network_text},
        {"layer": "physical", "text": (
            f"The modeled minimum is {physical['minRtt']['value']:g} ms over "
            f"{physical['distanceKm']['value']:g} km between the registered locations."
        )},
    ]


def analyze_run(directory: Path) -> Path:
    capture = read_json(directory / "capture.json")
    if capture.get("version") != 1:
        raise RunFailure("CAPTURE_FAILED", "Unsupported capture metadata version.")
    try:
        packets = read_flow(directory / "capture.pcap", capture)
    except dpkt.UnpackError as error:
        raise RunFailure("CAPTURE_FAILED", f"Could not decode the capture: {error}") from error

    source, target = capture["source"], capture["resolvedTarget"]
    application, application_events = application_layer(capture)
    dropped = capture["capture"]["dropped"]
    transport, network, packet_events, window_closed = packet_layers(packets, dropped)
    layers = {
        "application": application,
        "transport": transport,
        "network": network,
        "physical": physical_layer(source["location"], target["location"], transport["rtt"]),
    }
    regime, explanations = explain(layers, window_closed, dropped)
    started_at = timestamp(capture["startNs"])
    result = {
        "runId": capture["runId"],
        "sourceId": source["id"],
        "target": {"kind": "preset", "id": target["id"]},
        "status": "done",
        "createdAt": started_at,
        "startedAt": started_at,
        "finishedAt": timestamp(capture["finishNs"]),
        "source": source,
        "resolvedTarget": target,
        "layers": layers,
        "timeline": sorted(application_events + packet_events, key=lambda entry: entry["t"]),
        "regime": regime,
        "explanations": explanations,
        "artifacts": {},
    }
    error = next(contract_validator().iter_errors(result), None)
    if error:
        raise RunFailure("INTERNAL", f"Invalid RunResult at {error.json_path}: {error.message}")
    output = directory / "result.json"
    write_json(output, result)
    return output
