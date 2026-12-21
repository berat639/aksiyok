import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sync_cloudflare_dns import Cloudflare, main, reconcile
from tenant_routes import tenant_routers


class FakeCloudflare:
    def __init__(self, records=()):
        self.existing = list(records)
        self.created = []

    def records(self):
        return self.existing

    def create(self, host, ip):
        self.created.append((host, ip))


class CloudflareDnsTest(unittest.TestCase):
    def test_creates_missing_records_without_changing_other_records(self):
        client = FakeCloudflare([
            {"name": "mail.aksatmaz.com", "type": "A", "content": "192.0.2.2", "proxied": False},
            {"name": "existing.aksatmaz.com", "type": "A", "content": "192.0.2.1", "proxied": False},
        ])
        eligible, failures = reconcile(client, {"existing.aksatmaz.com", "new.aksatmaz.com"}, "192.0.2.1")
        self.assertEqual([], failures)
        self.assertEqual({"existing.aksatmaz.com", "new.aksatmaz.com"}, eligible)
        self.assertEqual([("new.aksatmaz.com", "192.0.2.1")], client.created)

    def test_rejects_conflicting_records_but_creates_other_hosts(self):
        for record in [
            {"type": "A", "content": "192.0.2.2", "proxied": False},
            {"type": "A", "content": "192.0.2.1", "proxied": True},
            {"type": "AAAA", "content": "2001:db8::1", "proxied": False},
            {"type": "CNAME", "content": "other.example", "proxied": False},
        ]:
            with self.subTest(record=record):
                client = FakeCloudflare([{"name": "conflict.aksatmaz.com", **record}])
                eligible, failures = reconcile(client, {"conflict.aksatmaz.com", "new.aksatmaz.com"}, "192.0.2.1")
                self.assertEqual(1, len(failures))
                self.assertEqual({"new.aksatmaz.com"}, eligible)
                self.assertEqual([("new.aksatmaz.com", "192.0.2.1")], client.created)

    def test_paginates_all_records(self):
        client = Cloudflare("zone123", "test-token")
        with patch.object(client, "request", side_effect=[
            {"result": [{"name": "one"}], "result_info": {"total_pages": 2}},
            {"result": [{"name": "two"}], "result_info": {"total_pages": 2}},
        ]) as request:
            self.assertEqual([{"name": "one"}, {"name": "two"}], client.records())
            self.assertEqual(2, request.call_count)

    def test_create_failure_is_reported_without_blocking_next_host(self):
        client = FakeCloudflare()
        with patch.object(client, "create", side_effect=[RuntimeError("quota exceeded"), None]) as create:
            eligible, failures = reconcile(client, {"a.aksatmaz.com", "b.aksatmaz.com"}, "192.0.2.1")
        self.assertEqual(["a.aksatmaz.com: quota exceeded"], failures)
        self.assertEqual({"b.aksatmaz.com"}, eligible)
        self.assertEqual(2, create.call_count)

    def test_reserved_host_is_not_created_or_routed(self):
        client = FakeCloudflare()
        eligible, failures = reconcile(client, {"api.aksatmaz.com"}, "192.0.2.1")
        self.assertEqual(set(), eligible)
        self.assertEqual(1, len(failures))
        self.assertEqual([], client.created)

    def test_conflict_does_not_create_new_route_and_existing_route_is_preserved(self):
        old_host = "old.aksatmaz.com"
        conflict = "conflict.aksatmaz.com"
        new_host = "new.aksatmaz.com"
        client = FakeCloudflare([
            {"name": conflict, "type": "AAAA", "content": "2001:db8::1", "proxied": False},
            {"name": old_host, "type": "A", "content": "192.0.2.1", "proxied": False},
        ])
        with tempfile.TemporaryDirectory() as directory:
            routes = Path(directory) / "routes.json"
            routes.write_text(json.dumps({"http": {"routers": tenant_routers([old_host])}}))
            env = {"AXAMAZ_DNS_IP": "192.0.2.1", "AXAMAZ_DB_CONTAINER": "db",
                   "CLOUDFLARE_ZONE_ID": "zone123", "CLOUDFLARE_API_TOKEN": "test-token"}
            with patch.dict("os.environ", env), patch("sync_cloudflare_dns.ROUTES", routes), \
                    patch("sync_cloudflare_dns.business_hosts", return_value={old_host, conflict, new_host}), \
                    patch("sync_cloudflare_dns.Cloudflare", return_value=client), \
                    patch("sync_cloudflare_dns.resolves", return_value=True) as resolve:
                with self.assertRaisesRegex(RuntimeError, "conflicting DNS record"):
                    main()
            routers = json.loads(routes.read_text())["http"]["routers"]
            self.assertEqual(tenant_routers([old_host, new_host]), routers)
            resolve.assert_called_once_with(new_host, "192.0.2.1")
