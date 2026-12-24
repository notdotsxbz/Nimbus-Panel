#!/usr/bin/env python3
"""Opt-in EC2 panel DDNS. Updates only the explicitly selected existing A record."""
import getpass
import ipaddress
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

CONFIG = pathlib.Path("/etc/nimbus/panel-dns-sync.json")
SERVICE = "nimbus-panel-dns-sync.service"
TIMER = "nimbus-panel-dns-sync.timer"
IMDS = "http://169.254.169.254/latest"
CF = "https://api.cloudflare.com/client/v4/zones/"

class SyncError(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

def request(url, method="GET", headers=None, body=None, timeout=10):
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with OPENER.open(req, timeout=timeout) as response:
            return response.read(2_000_000)
    except (OSError, urllib.error.URLError) as exc:
        # Do not print headers, response bodies, tokens or private configuration.
        raise SyncError("Request failed" + (f" (HTTP {exc.code})" if isinstance(exc, urllib.error.HTTPError) else "")) from None

def ec2_ip():
    token = request(IMDS + "/api/token", "PUT",
                    {"X-aws-ec2-metadata-token-ttl-seconds": "60"}, timeout=3).decode()
    ip = ipaddress.IPv4Address(request(IMDS + "/meta-data/public-ipv4",
        headers={"X-aws-ec2-metadata-token": token}, timeout=3).decode().strip())
    if not ip.is_global or ip.is_multicast:
        raise SyncError("EC2 metadata did not return a public IPv4.")
    return str(ip)

def validate_config(config):
    if not re.fullmatch(r"[0-9a-f]{32}", config.get("zone_id", "")):
        raise SyncError("Invalid Cloudflare zone ID.")
    hostname = config.get("hostname", "")
    if len(hostname) > 253 or "." not in hostname or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in hostname.split(".")
    ):
        raise SyncError("Invalid exact panel hostname.")
    if not config.get("token") or not re.fullmatch(r"[A-Za-z0-9_-]{10,256}", config["token"]):
        raise SyncError("Invalid API token format.")
    if "record_id" in config and not re.fullmatch(r"[0-9a-f]{32}", config["record_id"]):
        raise SyncError("Invalid DNS record ID.")

def cloudflare(config, suffix, method="GET", body=None):
    validate_config(config)
    raw = request(CF + config["zone_id"] + "/dns_records" + suffix, method,
        {"Authorization": "Bearer " + config["token"], "Content-Type": "application/json"},
        json.dumps(body).encode() if body is not None else None)
    data = json.loads(raw)
    if not data.get("success"):
        raise SyncError("Cloudflare rejected the request; verify zone and token permissions.")
    return data.get("result")

def exact_record(config):
    query = "?" + urllib.parse.urlencode({"name.exact": config["hostname"], "per_page": 100})
    records = cloudflare(config, query)
    if (not isinstance(records, list) or len(records) != 1
        or records[0].get("type") != "A" or records[0].get("name") != config["hostname"]):
        raise SyncError("Expected exactly one existing A record for the panel hostname. Review DNS manually.")
    record = records[0]
    if not re.fullmatch(r"[0-9a-f]{32}", record.get("id", "")):
        raise SyncError("Cloudflare record ID not verified.")
    if config.get("record_id") and record["id"] != config["record_id"]:
        raise SyncError("Panel DNS record changed identity; reconfigure explicitly.")
    return record

def sync(config):
    ip = ec2_ip()
    record = exact_record(config)
    if record["content"] == ip:
        print("Panel DNS already matches EC2 public IPv4.")
        return False
    # Patch only content: retain TTL, proxy status, comments, and all unrelated records.
    saved = cloudflare(config, "/" + record["id"], "PATCH", {"content": ip})
    if (not isinstance(saved, dict) or saved.get("id") != record["id"]
        or saved.get("type") != "A" or saved.get("name") != config["hostname"]
        or saved.get("content") != ip or saved.get("proxied") != record.get("proxied")):
        raise SyncError("Cloudflare IP update could not be confirmed.")
    print("Panel DNS synchronized:", config["hostname"], "->", ip)
    return True

def load_config():
    st = CONFIG.stat()
    if st.st_uid != 0 or st.st_mode & 0o077 or CONFIG.is_symlink():
        raise SyncError("Configuration must be root-owned, mode 0600, and not a symlink.")
    config = json.loads(CONFIG.read_text())
    validate_config(config)
    if not config.get("record_id"):
        raise SyncError("DNS record identity is not pinned. Configure first.")
    return config

def configure():
    if os.geteuid() != 0:
        raise SyncError("Run configuration with sudo.")
    ip = ec2_ip()
    config = {
        "hostname": input("Exact panel hostname (not a URL): ").strip().lower().rstrip("."),
        "zone_id": input("Cloudflare Zone ID: ").strip().lower(),
        "token": getpass.getpass("Scoped Cloudflare DNS API token (hidden): ").strip(),
    }
    validate_config(config)
    record = exact_record(config)
    config["record_id"] = record["id"]
    print("Selected A record:", config["hostname"], "current:", record["content"], "EC2:", ip)
    if input("Allow automatic updates to this exact DNS record? Type YES: ").strip() != "YES":
        raise SyncError("Configuration cancelled; no DNS change made.")
    CONFIG.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".panel-dns-", dir=CONFIG.parent)
    try:
        with os.fdopen(fd, "w") as handle:
            os.fchmod(handle.fileno(), 0o600)
            json.dump(config, handle)
        os.replace(name, CONFIG)
    finally:
        if os.path.exists(name):
            os.unlink(name)
    print("DNS configuration saved at", CONFIG)

def install():
    configure()
    # Copy to an independent root-controlled executable so the timer works when
    # the panel/API/MongoDB is down or the website domain is stale.
    target = pathlib.Path("/usr/local/lib/nimbus/panel-dns-sync.py")
    target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    target.write_bytes(pathlib.Path(__file__).read_bytes())
    target.chmod(0o755)
    units = pathlib.Path("/etc/systemd/system")
    (units / SERVICE).write_text("""[Unit]
Description=Nimbus EC2 panel DNS synchronization
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/lib/nimbus/panel-dns-sync.py sync
TimeoutStartSec=40
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
""")
    (units / TIMER).write_text("""[Unit]
Description=Reconcile Nimbus panel DNS after boot and every minute

[Timer]
OnBootSec=15s
OnUnitActiveSec=60s
AccuracySec=5s
Unit=nimbus-panel-dns-sync.service

[Install]
WantedBy=timers.target
""")
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", TIMER], check=True)
    subprocess.run(["systemctl", "start", SERVICE], check=True)
    print("Automatic panel DNS updates enabled.")

def main():
    try:
        if sys.argv[1:] == ["install"]:
            install()
        elif sys.argv[1:] == ["sync"]:
            sync(load_config())
        else:
            raise SyncError("Usage: panel-dns-sync.py install|sync")
    except (SyncError, OSError, ValueError, subprocess.CalledProcessError) as exc:
        print("Nimbus panel DNS:", str(exc) if isinstance(exc, SyncError) else "operation failed; check configuration and service logs", file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())
