#!/usr/bin/env python3
"""DarkSoul AI VPS agent. Executes only fixed, read-only diagnostic tasks."""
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

def run_readonly(args):
    result = subprocess.run(
        args,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    output = (result.stdout or "") + (result.stderr or "")
    return {"exit_code": result.returncode, "output": output[:MAX_OUTPUT]}

def execute(task):
    if task == "status":
        return {
            "hostname": socket.gethostname(),
            "platform": run_readonly(["uname", "-a"])["output"].strip(),
            "uptime": run_readonly(["uptime", "-p"])["output"].strip(),
        }
    if task == "disk":
        return run_readonly(["df", "-h", "/"])
    if task == "memory":
        return run_readonly(["free", "-h"])
    if task == "processes":
        return run_readonly(["ps", "-eo", "pid,comm,%cpu,%mem", "--sort=-%cpu"])
    raise ValueError("Tugas tidak masuk daftar izin.")

def main():
    print("DarkSoul VPS Agent aktif:", AGENT_ID)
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
                print("Selesai:", command_id, task)
            except Exception as exc:
                request({
                    "action": "agent_complete",
                    "agent_id": AGENT_ID,
                    "id": command_id,
                    "success": False,
                    "error": str(exc)[:1000],
                })
                print("Gagal:", command_id, str(exc))
        except urllib.error.HTTPError as exc:
            print("HTTP error:", exc.code)
            time.sleep(10)
        except Exception as exc:
            print("Agent error:", str(exc)[:300])
            time.sleep(10)

if __name__ == "__main__":
    main()
