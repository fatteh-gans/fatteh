#!/usr/bin/env python3
"""DarkSoul AI VPS agent. Runs a fixed allowlist of diagnostic tasks only."""
import json
import os
import re
import socket
import tempfile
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
PROJECT_ROOT = "/opt/darksoul-projects"
MAX_PROJECT_FILES = 40
MAX_FILE_BYTES = 100000
MAX_PROJECT_BYTES = 1000000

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

def safe_project_name(value):
    return isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,39}", value) is not None

def safe_relative_path(value):
    if not isinstance(value, str) or not value or len(value) > 160 or value.startswith("/"):
        return False
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    if any(part.startswith(".") for part in parts):
        return False
    if re.search(r"(^|/)(\.env(?:\..*)?|.*\.(?:pem|key)|secrets?|credentials?|\.git)(/|$)", value, re.I):
        return False
    return True

def project_operation(task, payload):
    payload = payload if isinstance(payload, dict) else {}
    name = payload.get("project_name")
    if not safe_project_name(name):
        raise ValueError("Nama project tidak valid.")
    os.makedirs(PROJECT_ROOT, mode=0o750, exist_ok=True)
    root = os.path.realpath(PROJECT_ROOT)
    project_dir = os.path.join(root, name)
    if os.path.commonpath([root, os.path.abspath(project_dir)]) != root:
        raise ValueError("Lokasi project tidak valid.")
    if task == "preview_project":
        if not os.path.isdir(project_dir) or os.path.islink(project_dir):
            raise ValueError("Project tidak ditemukan.")
        def read_preview_file(filename, required=False):
            full = os.path.join(project_dir, filename)
            if os.path.islink(full) or not os.path.isfile(full):
                if required:
                    raise ValueError("File index.html tidak ditemukan.")
                return ""
            real = os.path.realpath(full)
            if os.path.commonpath([project_dir, real]) != project_dir:
                raise ValueError("File preview berada di luar project.")
            size = os.path.getsize(real)
            if size > 100000:
                raise ValueError("File preview melebihi batas 100 KB.")
            with open(real, "r", encoding="utf-8", errors="replace") as handle:
                return handle.read(100001)
        html = read_preview_file("index.html", required=True)
        css = read_preview_file("style.css")
        return {"project": name, "directory": project_dir, "html": html, "css": css,
                "preview_note": "Preview sandbox; JavaScript inline diizinkan, akses jaringan dan origin parent diblokir."}
    if task == "inspect_project":
        if not os.path.isdir(project_dir) or os.path.islink(project_dir):
            raise ValueError("Project tidak ditemukan.")
        found = []
        for current, dirs, files in os.walk(project_dir, followlinks=False):
            dirs[:] = [d for d in dirs if not d.startswith(".") and not os.path.islink(os.path.join(current, d))]
            for filename in files:
                full = os.path.join(current, filename)
                rel = os.path.relpath(full, project_dir).replace(os.sep, "/")
                if safe_relative_path(rel) and not os.path.islink(full):
                    found.append({"path": rel, "bytes": os.path.getsize(full)})
                    if len(found) >= 200:
                        break
            if len(found) >= 200:
                break
        return {"project": name, "directory": project_dir, "files": found}
    files = payload.get("files")
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_PROJECT_FILES:
        raise ValueError("Project harus berisi 1-40 file.")
    validated = []
    seen = set()
    total = 0
    for item in files:
        rel = item.get("path") if isinstance(item, dict) else None
        content = item.get("content") if isinstance(item, dict) else None
        if not safe_relative_path(rel) or not isinstance(content, str) or rel in seen:
            raise ValueError("Path/konten file tidak valid atau path duplikat.")
        encoded = content.encode("utf-8")
        total += len(encoded)
        if len(encoded) > MAX_FILE_BYTES or total > MAX_PROJECT_BYTES:
            raise ValueError("Batas ukuran file/project terlampaui.")
        validated.append((rel, content, len(encoded)))
        seen.add(rel)
    if task == "create_project":
        if os.path.exists(project_dir):
            raise FileExistsError("Folder project sudah ada. Gunakan update project setelah memeriksa isinya.")
        os.makedirs(project_dir, mode=0o750)
    elif task == "update_project":
        if payload.get("replace") is not True:
            raise ValueError("Update tidak disetujui.")
        if not os.path.isdir(project_dir) or os.path.islink(project_dir):
            raise ValueError("Project tujuan tidak ditemukan.")
    else:
        raise ValueError("Operasi project tidak dikenal.")
    written = []
    for rel, content, byte_count in validated:
        destination = os.path.abspath(os.path.join(project_dir, *rel.split("/")))
        if os.path.commonpath([project_dir, destination]) != project_dir:
            raise ValueError("Path keluar dari folder project.")
        parent = os.path.dirname(destination)
        os.makedirs(parent, mode=0o750, exist_ok=True)
        cursor = project_dir
        for part in rel.split("/")[:-1]:
            cursor = os.path.join(cursor, part)
            if os.path.islink(cursor):
                raise ValueError("Symlink tidak diizinkan.")
        if os.path.islink(destination):
            raise ValueError("File symlink tidak diizinkan.")
        if task == "create_project" and os.path.exists(destination):
            raise FileExistsError("File sudah ada: " + rel)
        fd, temp_path = tempfile.mkstemp(prefix=".darksoul-", dir=parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, destination)
        finally:
            if os.path.exists(temp_path):
                os.unlink(temp_path)
        written.append({"path": rel, "bytes": byte_count})
    return {"success": True, "project": name, "directory": project_dir, "written": written, "total_bytes": total}

def execute(task, payload=None):
    if task in ("create_project", "update_project", "inspect_project", "preview_project"):
        return project_operation(task, payload)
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
        os.makedirs(PROJECT_ROOT, mode=0o750, exist_ok=True)
        entries = []
        for item in sorted(os.scandir(PROJECT_ROOT), key=lambda entry: entry.name.lower()):
            if item.is_dir(follow_symlinks=False) and not item.is_symlink() and safe_project_name(item.name):
                entries.append(item.name)
        return {"directory": PROJECT_ROOT, "folders": entries[:100]}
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
                result = execute(task, command.get("payload") or {})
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
