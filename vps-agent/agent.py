#!/usr/bin/env python3
"""DarkSoul AI VPS agent. Runs a fixed allowlist of diagnostic tasks only."""
import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request

API_URL = os.environ.get("DARKSOUL_VPS_API", "https://fatteh.vercel.app/api/vps").rstrip("/")
TOKEN = os.environ.get("VPS_AGENT_TOKEN", "")
AGENT_ID = os.environ.get("VPS_AGENT_ID", socket.gethostname())[:64]
POLL_SECONDS = 5
MAX_OUTPUT = 12000
SAFE_DIR = "/opt/darksoul-vps"

if not TOKEN:
    raise SystemExit("VPS_AGENT_TOKEN belum diatur.")
if not API_URL.startswith("https://"):
    raise SystemExit("DARKSOUL_VPS_API wajib menggunakan HTTPS.")

def request(payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API_URL,
        data=data,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + TOKEN,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        raw = response.read(200000).decode("utf-8")
        return json.loads(raw) if raw else {}

def run_fixed(args, timeout=10):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
    output = (result.stdout or "") + (result.stderr or "")
    return {"exit_code": result.returncode, "output": output[:MAX_OUTPUT]}

def execute(task):
    if task == "status":
        return {
            "hostname": socket.gethostname(),
            "platform": run_fixed(["uname", "-a"])["output"].strip(),
            "uptime": run_fixed(["uptime", "-p"])["output"].strip(),
        }
    if task == "disk":
        return run_fixed(["df", "-h", "/"])
    if task == "memory":
        return run_fixed(["free", "-h"])
    if task == "processes":
        return run_fixed(["ps", "-eo", "pid,comm,%cpu,%mem", "--sort=-%cpu"])
    if task == "pwd":
        return {"working_directory": os.getcwd()}
    if task == "list_projects":
        os.makedirs("/opt", exist_ok=True)
        entries = []
        for item in sorted(os.scandir("/opt"), key=lambda entry: entry.name.lower()):
            if item.is_dir(follow_symlinks=False) and not item.name.startswith("."):
                entries.append(item.name)
        return {"directory": "/opt", "folders": entries[:100]}
    if task == "tools":
        versions = {}
        for name, args in {
            "python": ["python3", "--version"], "node": ["node", "--version"],
            "npm": ["npm", "--version"], "git": ["git", "--version"],
            "java": ["java", "-version"], "docker": ["docker", "--version"],
            "curl": ["curl", "--version"],
        }.items():
            try:
                result = run_fixed(args, timeout=5)
                versions[name] = result["output"].strip().splitlines()[0] if result["output"].strip() else ("tersedia" if result["exit_code"] == 0 else "tidak tersedia")
            except (FileNotFoundError, subprocess.TimeoutExpired):
                versions[name] = "tidak tersedia"
        return {"installed_tools": versions}
    if task == "cpu":
        return {"logical_cpus": os.cpu_count(), "load_average": list(os.getloadavg()) if hasattr(os, "getloadavg") else None, "uptime": run_fixed(["uptime", "-p"])["output"].strip()}
    if task == "network":
        return {"interfaces": run_fixed(["ip", "-brief", "addr"])["output"], "routes": run_fixed(["ip", "route"])["output"]}
    if task == "ports":
        return run_fixed(["ss", "-tuln"])
    if task == "agent_logs":
        try:
            with open(os.path.join(SAFE_DIR, "agent.log"), "r", encoding="utf-8", errors="replace") as log_file:
                return {"file": os.path.join(SAFE_DIR, "agent.log"), "last_lines": log_file.read()[-8000:]}
        except FileNotFoundError:
            return {"file": os.path.join(SAFE_DIR, "agent.log"), "message": "Log belum tersedia."}
    if task == "docker":
        try:
            return run_fixed(["docker", "ps", "-a", "--format", "table {{.Names}}\\t{{.Status}}\\t{{.Image}}"], timeout=8)
        except FileNotFoundError:
            return {"message": "Docker tidak terpasang."}
    if task == "services":
        try:
            return run_fixed(["service", "--status-all"], timeout=8)
        except FileNotFoundError:
            return {"message": "Utilitas service tidak tersedia."}
    raise ValueError("Tugas tidak masuk daftar izin.")

def main():
    print("DarkSoul VPS Agent aktif:", AGENT_ID, flush=True)
    while True:
        try:
            data = request({"action": "agent_claim", "agent_id": AGENT_ID})
            command = data.get("command")
            if not command:
                time.sleep(POLL_SECONDS)
                continue
            command_id = command.get("id")
            task = command.get("action")
            try:
                result = execute(task)
                request({
                    "action": "agent_complete",
                    "agent_id": AGENT_ID,
                    "id": command_id,
                    "success": True,
                    "result": result,
                })
                print("Selesai:", command_id, task, flush=True)
            except Exception as exc:
                request({
                    "action": "agent_complete",
                    "agent_id": AGENT_ID,
                    "id": command_id,
                    "success": False,
                    "error": str(exc)[:1000],
                })
                print("Gagal:", command_id, str(exc), flush=True)
        except urllib.error.HTTPError as exc:
            print("HTTP error:", exc.code, flush=True)
            time.sleep(10)
        except Exception as exc:
            print("Agent error:", str(exc)[:300], flush=True)
            time.sleep(10)

if __name__ == "__main__":
    main()
