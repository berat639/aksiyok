"""Build the authoritative zone from a reviewed base and explicit business hosts."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import tempfile

import dns.rdataset
import dns.resolver
import dns.zone

from tenant_routes import HOST, tenant_routers

ORIGIN = "aksatmaz.com."
BASE_ZONE = Path("/etc/bind/axamaz.base")
ZONE = Path("/var/lib/bind/db.aksatmaz.com")
ROUTES = Path("/etc/dokploy/traefik/dynamic/axamaz-tenants.yml")


def business_hosts(container):
    query = """SELECT d.hostname FROM clinic_domains d JOIN clinics c ON c.id = d.clinic_id
               WHERE d.is_active AND c.is_active AND d.hostname LIKE '%.aksatmaz.com'
               AND NOT EXISTS (SELECT 1 FROM clinic_domains shared
                               WHERE shared.clinic_id = c.id AND shared.hostname = 'aksatmaz.com')"""
    names = subprocess.check_output(
        ["docker", "exec", container, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
         "-U", "axamaz", "-d", "axamaz", "-c", query], text=True,
    ).splitlines()
    return {host for host in names if HOST.fullmatch(host)}


def build_zone(base, hosts, ip, previous=None):
    zone = dns.zone.from_text(base, origin=ORIGIN, relativize=False, allow_include=False)
    if len(zone.get_rdataset(ORIGIN, "NS")) < 2:
        raise ValueError("Primary and secondary name servers are required")
    if not zone.get_rdataset(ORIGIN, "A"):
        raise ValueError("Missing apex A record")
    if any(name.is_wild() for name in zone.nodes):
        raise ValueError("Wildcard records are not supported")
    static = {name.to_text().rstrip(".").lower() for name in zone.nodes}
    static.update(f"{label}.aksatmaz.com" for label in ("www", "api", "app", "panel", "admin", "mail", "ns1", "ns2", "dokploy", "traefik"))
    conflicts = hosts & static
    if conflicts:
        raise ValueError(f"Static DNS names must not be assigned to businesses: {sorted(conflicts)}")
    for host in hosts:
        if not HOST.fullmatch(host):
            raise ValueError(f"Invalid business host: {host}")
        zone.replace_rdataset(host + ".", dns.rdataset.from_text("IN", "A", 60, ip))
    if previous:
        old = dns.zone.from_text(previous, origin=ORIGIN, relativize=False, allow_include=False)
        soa = zone.get_rdataset(ORIGIN, "SOA")
        serial = old.get_rdataset(ORIGIN, "SOA")[0].serial
        record = soa[0]
        zone.replace_rdataset(ORIGIN, dns.rdataset.from_rdata(soa.ttl, record.replace(serial=serial)))
        if record.serial <= serial and sorted(zone.to_text().splitlines()) == sorted(old.to_text().splitlines()):
            return previous
        zone.replace_rdataset(ORIGIN, dns.rdataset.from_rdata(soa.ttl, record.replace(serial=max(record.serial, serial + 1))))
    return zone.to_text(relativize=False)


def publish(path, data, validate=False):
    if path.exists() and path.read_text() == data:
        return False
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        if validate:
            subprocess.run(["named-checkzone", ORIGIN, tmp.name], check=True)
        os.chmod(tmp.name, 0o644)
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bootstrap", action="store_true", help="Write only the initial zone before BIND is started")
    args = parser.parse_args()
    ip = str(ipaddress.IPv4Address(os.environ["AXAMAZ_DNS_IP"]))
    hosts = business_hosts(os.environ["AXAMAZ_DB_CONTAINER"])
    previous = ZONE.read_text() if ZONE.exists() else None
    if args.bootstrap and previous:
        raise RuntimeError("Refusing to replace an existing zone during bootstrap")
    zone = build_zone(BASE_ZONE.read_text(), hosts, ip, previous)
    publish(ZONE, zone, validate=True)
    if args.bootstrap:
        return
    local = dns.resolver.Resolver(configure=False)
    local.nameservers = [ip]
    serial = dns.zone.from_text(zone, origin=ORIGIN).get_rdataset("@", "SOA")[0].serial
    if local.resolve(ORIGIN, "SOA", lifetime=3)[0].serial != serial:
        subprocess.run(["rndc", "reload", "aksatmaz.com"], check=True)

    # Don't request a certificate until public DNS answers for that exact name.
    existing = json.loads(ROUTES.read_text())["http"]["routers"] if ROUTES.exists() else {}
    ready = {host for host in hosts if f"axamaz-panel-{host.split('.')[0]}" in existing}
    def resolves(host):
        try:
            answers = dns.resolver.resolve(host + ".", "A", lifetime=3)
            return {rr.address for rr in answers} == {ip}
        except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer, dns.resolver.LifetimeTimeout, dns.resolver.NoNameservers):
            return False

    pending = sorted(hosts - ready)
    with ThreadPoolExecutor(max_workers=8) as pool:
        ready.update(host for host, ok in zip(pending, pool.map(resolves, pending)) if ok)
    if hosts - ready:
        print(f"Waiting for public DNS: {len(hosts - ready)}")
    publish(ROUTES, json.dumps({"http": {"routers": tenant_routers(ready)}}, indent=2) + "\n")


if __name__ == "__main__":
    main()
