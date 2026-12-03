import ipaddress
import json
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import dpkt

from worker.analyze import analyze_run
from worker.capture import MAX_BYTES, capture_run
from worker.common import CONTRACTS, RunFailure, contract_validator, read_json, write_json
from worker.verify import resolve_preset


class PresetTests(unittest.TestCase):
    def setUp(self):
        self.preset = read_json(CONTRACTS / "targets.json")[0]

    def test_placeholder_reports_that_a_live_registry_is_required(self):
        self.preset["url"] = "https://target.example/small"
        with self.assertRaisesRegex(RunFailure, "placeholder or local name") as error:
            resolve_preset(self.preset, 1)
        self.assertEqual(error.exception.code, "TARGET_UNREACHABLE")

    def test_mixed_public_and_non_public_dns_answers_are_rejected(self):
        self.preset["url"] = "https://example.com/test"
        for blocked in ("127.0.0.1", "169.254.169.254", "100.64.0.1", "::ffff:8.8.8.8", "ff02::1", "fec0::1"):
            with self.subTest(blocked=blocked), patch("worker.verify.subprocess.run") as resolve:
                resolve.return_value.stdout = json.dumps({
                    "addresses": ["93.184.215.14", blocked],
                    "startNs": 0,
                    "durationMs": 1,
                })
                with self.assertRaises(RunFailure) as error:
                    resolve_preset(self.preset, 1)
                self.assertEqual(error.exception.code, "TARGET_BLOCKED")

    def test_resolution_times_out_before_capture(self):
        self.preset["url"] = "https://example.com/test"
        with patch("worker.verify.subprocess.run", side_effect=subprocess.TimeoutExpired("dns", 1)):
            with self.assertRaises(RunFailure) as error:
                resolve_preset(self.preset, 1)
        self.assertEqual(error.exception.code, "TIMEOUT")

    def test_caps_cannot_be_increased(self):
        with self.assertRaisesRegex(ValueError, "max-bytes"):
            capture_run({}, self.preset, Path("."), "any", max_bytes=MAX_BYTES + 1)


class AnalyzeTests(unittest.TestCase):
    def setUp(self):
        out = tempfile.TemporaryDirectory()
        self.addCleanup(out.cleanup)
        self.directory = Path(out.name)
        fixture = read_json(CONTRACTS / "fixtures" / "far-small.json")
        self.start = 1_800_000_000
        self.capture = {
            "version": 1, "runId": "capture-test", "startNs": self.start * 10**9,
            "finishNs": self.start * 10**9 + 420_000_000,
            "source": fixture["source"], "resolvedTarget": fixture["resolvedTarget"],
            "dns": {"startNs": self.start * 10**9, "durationMs": 4},
            "capture": {"dropped": 0},
            "request": {
                "startNs": self.start * 10**9 + 10_000_000,
                "localIp": "192.0.2.11", "localPort": 49152,
                "httpVersion": "2", "tlsVersion": "TLS 1.3", "status": 200, "bytes": 2400,
                "timingsMs": {"lookup": 0, "connect": 100, "tls": 200, "send": 205,
                              "firstByte": 300, "total": 410},
            },
        }

    def frame(self, client, seq, ack, flags, payload=0, opts=b"", link_type=dpkt.pcap.DLT_LINUX_SLL2):
        request, target = self.capture["request"], self.capture["resolvedTarget"]
        local = (request["localIp"], request["localPort"])
        remote = (target["ip"], target["port"])
        (src, sport), (dst, dport) = (local, remote) if client else (remote, local)
        segment = dpkt.tcp.TCP(
            sport=sport, dport=dport, seq=seq, ack=ack, flags=flags,
            off=5 + len(opts) // 4, opts=opts, data=b"x" * payload, win=32768,
        )
        src_ip, dst_ip = ipaddress.ip_address(src), ipaddress.ip_address(dst)
        if src_ip.version == 6:
            ethertype = dpkt.ethernet.ETH_TYPE_IP6
            ip = dpkt.ip6.IP6(
                src=src_ip.packed, dst=dst_ip.packed, hlim=53,
                nxt=socket.IPPROTO_TCP, plen=len(segment), data=segment,
            )
        else:
            ethertype = dpkt.ethernet.ETH_TYPE_IP
            ip = dpkt.ip.IP(
                src=src_ip.packed, dst=dst_ip.packed, ttl=53,
                p=socket.IPPROTO_TCP, len=20 + len(segment), data=segment,
            )
        if link_type == dpkt.pcap.DLT_EN10MB:
            frame = dpkt.ethernet.Ethernet(type=ethertype, data=ip)
        else:
            frame = dpkt.sll2.SLL2(ethtype=ethertype, data=ip)
        return bytes(frame)[:160]

    def write_inputs(self, large_packet=False, link_type=dpkt.pcap.DLT_LINUX_SLL2):
        syn, ack = dpkt.tcp.TH_SYN, dpkt.tcp.TH_ACK
        opts = b"\x02\x04\x05\xb4\x01\x03\x03\x07"
        packets = [
            (0.010, self.frame(True, 100, 0, syn, opts=opts, link_type=link_type)),
            (0.110, self.frame(False, 900, 101, syn | ack, opts=opts, link_type=link_type)),
            (0.1101, self.frame(True, 101, 901, ack, link_type=link_type)),
        ]
        if large_packet:
            packets.append((0.31, self.frame(False, 901, 101, ack, payload=2400, link_type=link_type)))
        else:
            # The first two payload ranges are reordered. Only the third overlaps.
            packets.extend([
                (0.31, self.frame(False, 2101, 101, ack, payload=1200, link_type=link_type)),
                (0.32, self.frame(False, 901, 101, ack, payload=1200, link_type=link_type)),
                (0.33, self.frame(False, 901, 101, ack, payload=1200, link_type=link_type)),
            ])
        packets.append((0.34, self.frame(True, 101, 3301, ack, link_type=link_type)))
        with (self.directory / "capture.pcap").open("wb") as file:
            writer = dpkt.pcap.Writer(file, snaplen=160, linktype=link_type)
            for offset, packet in packets:
                writer.writepkt(packet, self.start + offset)
        write_json(self.directory / "capture.json", self.capture)

    def test_result_uses_contract_shape_and_replays_deterministically(self):
        self.write_inputs()
        output = analyze_run(self.directory)
        contents = output.read_bytes()
        result = read_json(output)
        self.assertTrue(contract_validator().is_valid(result))
        self.assertEqual(result["layers"]["transport"]["rtt"]["value"], 100)
        self.assertEqual(result["layers"]["transport"]["retransmits"]["value"], 1)
        self.assertEqual(result["layers"]["transport"]["rounds"][-1]["bytesDelivered"], 2400)
        self.assertEqual(result["layers"]["network"]["packetsReceived"]["value"], 4)
        self.assertEqual(result["layers"]["application"]["phases"]["serverWait"]["value"], 95)
        self.assertEqual(result["layers"]["application"]["phases"]["transfer"]["value"], 110)
        self.assertEqual([item["t"] for item in result["timeline"]], sorted(item["t"] for item in result["timeline"]))
        self.assertEqual(analyze_run(self.directory).read_bytes(), contents)

    def test_ipv6_offload_estimates_segments_without_claiming_retransmissions(self):
        self.capture["resolvedTarget"]["ip"] = "2001:db8::1"
        self.capture["request"]["localIp"] = "2001:db8::2"
        self.write_inputs(large_packet=True, link_type=dpkt.pcap.DLT_EN10MB)
        result = read_json(analyze_run(self.directory))
        self.assertTrue(result["layers"]["network"]["groMerged"])
        transport = result["layers"]["transport"]
        self.assertEqual(transport["segments"]["value"], 6)
        self.assertEqual(transport["segments"]["source"], "inferred")
        self.assertIsNone(transport["retransmits"])

    def test_kernel_drops_leave_completeness_dependent_metrics_null(self):
        self.capture["capture"]["dropped"] = 2
        self.write_inputs()
        layers = read_json(analyze_run(self.directory))["layers"]
        self.assertIsNone(layers["transport"]["segments"])
        self.assertIsNone(layers["transport"]["retransmits"])
        self.assertEqual(layers["transport"]["rounds"], [])

    def test_truncated_pcap_does_not_publish_a_result(self):
        self.write_inputs()
        pcap = self.directory / "capture.pcap"
        pcap.write_bytes(pcap.read_bytes()[:-1])
        with self.assertRaisesRegex(RunFailure, "Truncated pcap packet"):
            analyze_run(self.directory)
        self.assertFalse((self.directory / "result.json").exists())
