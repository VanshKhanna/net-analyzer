"""Summarize the TCP flow in a classic pcap written by the capture worker."""

from bisect import bisect_left
from dataclasses import dataclass
from ipaddress import ip_address
from pathlib import Path
from struct import Struct

import dpkt
from dpkt import pcap, tcp

from .common import RunFailure


LINK_DECODERS = {
    pcap.DLT_EN10MB: dpkt.ethernet.Ethernet,
    pcap.DLT_NULL: dpkt.loopback.Loopback,
    pcap.DLT_LOOP: dpkt.loopback.Loopback,
    pcap.DLT_LINUX_SLL: dpkt.sll.SLL,
    pcap.DLT_LINUX_SLL2: dpkt.sll2.SLL2,
}
PCAP_FORMATS = {
    b"\xa1\xb2\xc3\xd4": (">", 1000),
    b"\xd4\xc3\xb2\xa1": ("<", 1000),
    b"\xa1\xb2\x3c\x4d": (">", 1),
    b"\x4d\x3c\xb2\xa1": ("<", 1),
}
SEQ_MASK = 2**32 - 1


@dataclass(frozen=True)
class Packet:
    t: float
    outbound: bool
    flags: int
    seq: int
    ack: int
    window: int
    payload: int
    headers: int
    base_headers: int
    ttl: int
    ip_version: int
    mss: int | None = None
    scale: int | None = None


def pcap_records(path: Path):
    # Keep the original record length to handle offload packets whose IP length is zero.
    with path.open("rb") as file:
        header = file.read(24)
        if len(header) != 24 or header[:4] not in PCAP_FORMATS:
            raise RunFailure("CAPTURE_FAILED", "Expected a classic pcap file.")
        endian, ns_per_tick = PCAP_FORMATS[header[:4]]
        snapshot, link_type = Struct(endian + "II").unpack_from(header, 16)
        decoder = LINK_DECODERS.get(link_type & 0xFFFF)
        if decoder is None:
            raise RunFailure("CAPTURE_FAILED", f"Unsupported pcap link type {link_type}.")
        record = Struct(endian + "IIII")
        while record_header := file.read(record.size):
            if len(record_header) != record.size:
                raise RunFailure("CAPTURE_FAILED", "Truncated pcap record header.")
            seconds, ticks, included, original = record.unpack(record_header)
            if not 0 < included <= min(snapshot, original, 262144):
                raise RunFailure("CAPTURE_FAILED", "Invalid pcap record length.")
            data = file.read(included)
            if len(data) != included:
                raise RunFailure("CAPTURE_FAILED", "Truncated pcap packet.")
            yield seconds * 10**9 + ticks * ns_per_tick, original, decoder(data)


def option(options: dict, number: int, size: int) -> int | None:
    value = options.get(number)
    if value is not None and len(value) == size:
        return int.from_bytes(value, "big")
    return None


def read_flow(path: Path, metadata: dict) -> list[Packet]:
    target = metadata["resolvedTarget"]
    request = metadata["request"]
    remote = (ip_address(target["ip"]).packed, target["port"])
    local = (ip_address(request["localIp"]).packed, request["localPort"])
    packets = []
    for time_ns, wire_size, frame in pcap_records(path):
        ip = frame.data
        if not isinstance(ip, (dpkt.ip.IP, dpkt.ip6.IP6)) or not isinstance(ip.data, tcp.TCP):
            continue
        segment = ip.data
        direction = ((ip.src, segment.sport), (ip.dst, segment.dport))
        if direction not in ((local, remote), (remote, local)):
            continue

        link_headers = frame.__hdr_len__ + 4 * len(getattr(frame, "vlan_tags", ()))
        if ip.v == 4:
            if ip.offset or ip.mf:
                continue
            ip_headers = ip.hl * 4
            ip_size = ip.len or wire_size - link_headers
            base_headers, ttl = 40, ip.ttl
        else:
            if dpkt.ip.IP_PROTO_FRAGMENT in ip.extension_hdrs:
                continue
            ip_headers = 40 + sum(header.length for header in ip.all_extension_headers)
            ip_size = (40 + ip.plen) if ip.plen else wire_size - link_headers
            base_headers, ttl = 60, ip.hlim
        headers = ip_headers + segment.off * 4
        if segment.off < 5 or ip_size < headers:
            continue

        opts = dict(item for item in tcp.parse_opts(segment.opts) if item) if segment.flags & tcp.TH_SYN else {}
        packets.append(Packet(
            max(0, (time_ns - metadata["startNs"]) / 1e6),
            direction == (local, remote), segment.flags, segment.seq, segment.ack,
            segment.win, ip_size - headers, headers, base_headers, ttl, ip.v,
            option(opts, tcp.TCP_OPT_MSS, 2), option(opts, tcp.TCP_OPT_WSCALE, 1),
        ))
    if not packets:
        raise RunFailure("CAPTURE_FAILED", "The pcap has no packets for the recorded TCP connection.")
    return sorted(packets, key=lambda packet: packet.t)


def find_handshake(packets: list[Packet]) -> tuple[Packet | None, Packet | None, bool]:
    syn = None
    repeated = False
    for packet in packets:
        if packet.outbound and packet.flags & tcp.TH_SYN and not packet.flags & tcp.TH_ACK:
            if syn is None:
                syn = packet
            else:
                repeated = True
        elif (
            syn and not packet.outbound
            and packet.flags & (tcp.TH_SYN | tcp.TH_ACK) == (tcp.TH_SYN | tcp.TH_ACK)
            and packet.ack == (syn.seq + 1) & SEQ_MASK
        ):
            return syn, packet, repeated
    return syn, None, repeated


class SequenceCoverage:
    """Merge observed sequence ranges and distinguish overlap from reordering."""

    def __init__(self) -> None:
        self.ranges: list[tuple[int, int]] = []

    def add(self, start: int, end: int) -> bool:
        index = bisect_left(self.ranges, (start,))
        if index and self.ranges[index - 1][1] >= start:
            index -= 1
        after = index
        overlap = False
        while after < len(self.ranges) and self.ranges[after][0] <= end:
            previous_start, previous_end = self.ranges[after]
            overlap |= previous_start < end and previous_end > start
            start = min(start, previous_start)
            end = max(end, previous_end)
            after += 1
        self.ranges[index:after] = [(start, end)]
        return overlap


def sequence_offset(value: int, initial: int) -> int:
    return (value - initial - 1 + 2**31) % 2**32 - 2**31


def count_retransmits(packets: list[Packet], syn: Packet, syn_ack: Packet) -> int:
    coverage = {True: SequenceCoverage(), False: SequenceCoverage()}
    initial = {True: syn.seq, False: syn_ack.seq}
    retransmits = 0
    for packet in packets:
        if packet.payload and not packet.flags & tcp.TH_SYN:
            start = sequence_offset(packet.seq, initial[packet.outbound])
            if coverage[packet.outbound].add(start, start + packet.payload):
                retransmits += 1
    return retransmits


def delivery_rounds(packets: list[Packet], rtt: float, server: Packet) -> tuple[list[dict], bool]:
    data_packets = [packet for packet in packets if not packet.outbound and packet.payload]
    if not data_packets:
        return [], False
    start, last = data_packets[0].t, data_packets[-1].t
    latest_byte = 0
    delivered = 0
    window_closed = False
    rounds: dict[int, dict] = {}
    for packet in packets:
        if packet.t < start:
            continue
        if packet.outbound and packet.flags & tcp.TH_ACK:
            window_closed |= packet.window == 0 and packet.t < last
            ack = min(latest_byte, sequence_offset(packet.ack, server.seq))
            if ack <= delivered:
                continue
            delivered = ack
        elif not packet.outbound and packet.payload:
            latest_byte = max(latest_byte, sequence_offset(packet.seq, server.seq) + packet.payload)
        else:
            continue
        index = int((packet.t - start) / rtt)
        entry = rounds.setdefault(index, {
            "index": index, "t": round(start + index * rtt, 3),
            "bytesInFlight": 0, "bytesDelivered": delivered,
        })
        entry["bytesInFlight"] = max(entry["bytesInFlight"], latest_byte - delivered)
        entry["bytesDelivered"] = delivered
    return list(rounds.values()), window_closed


def segment_totals(
    packets: list[Packet], syn: Packet | None, syn_ack: Packet | None,
) -> tuple[int, int, bool]:
    advertised = {True: syn_ack.mss if syn_ack else None, False: syn.mss if syn else None}
    segments, headers = 0, 0
    merged = False
    for packet in packets:
        mss = advertised[packet.outbound]
        segment_count = 1
        if mss and not packet.flags & tcp.TH_SYN:
            limit = max(1, mss - (packet.headers - packet.base_headers))
            segment_count = max(1, (packet.payload + limit - 1) // limit)
        segments += segment_count
        headers += packet.headers * segment_count
        merged |= segment_count > 1
    return segments, headers, merged
