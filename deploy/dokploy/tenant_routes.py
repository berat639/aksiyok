"""Exact host rules for Dokploy's Traefik file provider."""

import re

HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.aksatmaz\.com")


def tenant_routers(hostnames):
    routers = {}
    for host in sorted(hostnames):
        if not HOST.fullmatch(host):
            raise ValueError(f"Invalid business host: {host}")
        rule = f"Host(`{host}`)"
        routers[f"axamaz-http-{host.split('.')[0]}"] = {
            "entryPoints": ["web"],
            "rule": rule,
            "priority": 100,
            "service": "noop@internal",
            "middlewares": ["redirect-to-https"],
        }
        for service, priority in (("axamaz-panel", 100), ("axamaz-ws", 200)):
            ws = service == "axamaz-ws"
            routers[f"{service}-{host.split('.')[0]}"] = {
                "entryPoints": ["websecure"],
                "rule": rule + (" && PathRegexp(`^/ws(/|$)`)" if ws else ""),
                "priority": priority,
                "service": f"{service}@docker",
                "tls": {} if ws else {"certResolver": "letsencrypt"},
            }
    return routers
