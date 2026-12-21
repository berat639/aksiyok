"""Reconcile business DNS records and exact-host Traefik routes."""

from concurrent.futures import ThreadPoolExecutor
import ipaddress
import json
import os
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import dns.resolver

from sync_tenant_dns import ROUTES, business_hosts, publish
from tenant_routes import HOST, tenant_routers

API = "https://api.cloudflare.com/client/v4"
RESERVED = {f"{label}.aksatmaz.com" for label in (
    "www", "api", "app", "panel", "admin", "mail", "ns1", "ns2", "dokploy", "traefik",
)}


class Cloudflare:
    def __init__(self, zone_id, token):
        if not zone_id.isalnum() or not token:
            raise ValueError("Cloudflare zone ID and API token are required")
        self.url = f"{API}/zones/{zone_id}/dns_records"
        self.token = token

    def request(self, method, url, data=None):
        body = json.dumps(data).encode() if data is not None else None
        request = Request(url, data=body, method=method, headers={
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
        })
        try:
            with urlopen(request, timeout=15) as response:
                result = json.load(response)
        except HTTPError as error:
            raise RuntimeError(f"Cloudflare DNS API returned HTTP {error.code}") from error
        if not result.get("success"):
            codes = [str(error.get("code", "unknown")) for error in result.get("errors", [])]
            raise RuntimeError(f"Cloudflare DNS API error: {', '.join(codes) or 'unknown'}")
        return result

    def records(self):
        records = []
        page = 1
        while True:
            result = self.request("GET", f"{self.url}?{urlencode({'page': page, 'per_page': 100})}")
            records.extend(result["result"])
            total_pages = result["result_info"]["total_pages"]
            if page >= total_pages:
                return records
            page += 1

    def create(self, host, ip):
        self.request("POST", self.url, {
            "type": "A", "name": host, "content": ip, "ttl": 60,
            "proxied": False, "comment": "Managed by Aksatmaz tenant DNS",
        })


def reconcile(client, hosts, ip):
    records_by_name = {}
    for record in client.records():
        records_by_name.setdefault(record["name"].lower().rstrip("."), []).append(record)
    failures = []
    eligible = set()
    for host in sorted(hosts):
        if not HOST.fullmatch(host):
            raise ValueError(f"Invalid business host: {host}")
        if host in RESERVED:
            failures.append(f"{host}: reserved hostname")
            continue
        address_records = [record for record in records_by_name.get(host, [])
                           if record["type"] in ("A", "AAAA", "CNAME")]
        if address_records:
            if (len(address_records) != 1 or address_records[0]["type"] != "A"
                    or address_records[0]["content"] != ip or address_records[0]["proxied"]):
                failures.append(f"{host}: conflicting DNS record")
            else:
                eligible.add(host)
            continue
        try:
            client.create(host, ip)
            eligible.add(host)
        except RuntimeError as error:
            failures.append(f"{host}: {error}")
    return eligible, failures


def resolves(host, ip):
    try:
        answers = dns.resolver.resolve(host + ".", "A", lifetime=3)
        return {answer.address for answer in answers} == {ip}
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer,
            dns.resolver.LifetimeTimeout, dns.resolver.NoNameservers):
        return False


def main():
    ip = str(ipaddress.IPv4Address(os.environ["AXAMAZ_DNS_IP"]))
    hosts = business_hosts(os.environ["AXAMAZ_DB_CONTAINER"])
    client = Cloudflare(os.environ["CLOUDFLARE_ZONE_ID"], os.environ["CLOUDFLARE_API_TOKEN"])
    eligible, failures = reconcile(client, hosts, ip)

    existing = json.loads(ROUTES.read_text())["http"]["routers"] if ROUTES.exists() else {}
    ready = {host for host in hosts if f"axamaz-panel-{host.split('.')[0]}" in existing}
    pending = sorted(eligible - ready)
    with ThreadPoolExecutor(max_workers=8) as pool:
        ready.update(host for host, ok in zip(pending, pool.map(lambda host: resolves(host, ip), pending)) if ok)
    if hosts - ready:
        print(f"Waiting for public DNS: {len(hosts - ready)}")
    publish(ROUTES, json.dumps({"http": {"routers": tenant_routers(ready)}}, indent=2) + "\n")
    if failures:
        raise RuntimeError("DNS reconciliation failed: " + "; ".join(failures))


if __name__ == "__main__":
    main()
