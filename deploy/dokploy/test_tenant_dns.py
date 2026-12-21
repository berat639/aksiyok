import unittest

import dns.zone

from sync_tenant_dns import ORIGIN, build_zone

BASE = """$TTL 3600
@ IN SOA ns1.aksatmaz.com. hostmaster.aksatmaz.com. (2026121901 3600 1200 1209600 60)
@ IN NS ns1.aksatmaz.com.
@ IN NS ns2.example.net.
@ IN A 192.0.2.1
ns1 IN A 192.0.2.1
@ IN MX 10 mail.example.net.
@ IN TXT "test-data"
"""


class ZoneTest(unittest.TestCase):
    def test_update_preserves_static_records(self):
        first = build_zone(BASE, {"test1.aksatmaz.com"}, "192.0.2.1")
        self.assertEqual(first, build_zone(BASE, {"test1.aksatmaz.com"}, "192.0.2.1", first))
        changed = build_zone(BASE, {"test2.aksatmaz.com"}, "192.0.2.1", first)
        zone = dns.zone.from_text(changed, origin=ORIGIN)
        self.assertEqual(zone.get_rdataset("@", "SOA")[0].serial, 2026121902)
        self.assertEqual(zone.get_rdataset("test2", "A")[0].address, "192.0.2.1")
        self.assertIsNone(zone.get_rdataset("test1", "A"))
        self.assertEqual(str(zone.get_rdataset("@", "MX")[0].exchange), "mail.example.net.")
        self.assertEqual(zone.get_rdataset("@", "TXT")[0].strings, (b"test-data",))

    def test_rejects_static_collision_and_wildcards(self):
        for host in ("ns1.aksatmaz.com", "*.aksatmaz.com", "a.b.aksatmaz.com", "other.example"):
            with self.assertRaises(ValueError):
                build_zone(BASE, {host}, "192.0.2.1")
        with self.assertRaises(ValueError):
            build_zone(BASE + "* IN A 192.0.2.1\n", set(), "192.0.2.1")
