const { Client } = require("ssh2");
const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");

const ORIGINS = new Set([
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
]);

const TASKS = {
  status: "printf '%s\\n' '=== HOST ==='; hostname; printf '%s\\n' '=== OS ==='; . /etc/os-release 2>/dev/null && printf '%s %s\\n' \"$NAME\" \"$VERSION\"; printf '%s\\n' '=== UPTIME ==='; uptime -p",
  disk: "df -h /",
  memory: "free -h",
  processes: "ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 16",
  ports: "ss -tuln | head -n 40",
  tools: "for x in python3 node npm git docker nginx; do if command -v \"$x\" >/dev/null 2>&1; then printf '%s: ' \"$x\"; \"$x\" --version 2>&1 | head -n 1; else printf '%s: tidak tersedia\\n' \"$x\"; fi; done",
  services: "systemctl --no-pager --type=service --state=running 2>/dev/null | head -n 35"
};

function send(res, status, data) { return res.status(status).json(data); }
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}
async function verifyOwner(req) {
  const token = bearer(req);
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
  const owner = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!token || !url || !key || !owner) return false;
  const response = await fetch(url + "/auth/v1/user", {
    headers: { apikey: key, Authorization: "Bearer " + token }
  });
  const user = await response.json().catch(() => ({}));
  return Boolean(response.ok && user.id && user.email_confirmed_at &&
    String(user.email || "").toLowerCase() === owner);
}
function publicIPv4(value) {
  if (net.isIP(value) !== 4) return false;
  const p = value.split(".").map(Number);
  const [a,b] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0)) return false;
  return true;
}
async function resolvePublicHost(host) {
  if (!host || host.length > 253 || /[^\w.-]/.test(host)) throw new Error("Host harus berupa IPv4 publik atau hostname VPS yang valid.");
  if (net.isIP(host)) {
    if (!publicIPv4(host)) throw new Error("Alamat IP privat atau khusus tidak diizinkan.");
    return host;
  }
  const rows = await dns.lookup(host, { all: true, verbatim: true });
  if (!rows.length || rows.some(row => !publicIPv4(row.address))) {
    throw new Error("Hostname harus mengarah hanya ke alamat IPv4 publik.");
  }
  return host;
}
function fingerprintOf(key) {
  const raw = Buffer.isBuffer(key) ? key : Buffer.from(String(key), "hex");
  return "SHA256:" + crypto.createHash("sha256").update(raw).digest("base64").replace(/=+$/, "");
}
function runSSH(input) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let fingerprint = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch {}
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("Koneksi SSH melewati batas waktu 12 detik.")), 12000);

    conn.on("keyboard-interactive", (_name, _instructions, _lang, _prompts, finishAuth) => {
      finishAuth([]);
    });
    conn.on("error", error => {
      if (fingerprint && !input.hostKeyFingerprint) {
        finish(reject, Object.assign(new Error("Perlu verifikasi host key VPS."), {
          code: "HOST_KEY_CONFIRM",
          fingerprint
        }));
      } else {
        finish(reject, new Error("Koneksi SSH gagal. Periksa host, port, username, autentikasi, dan host key."));
      }
    });
    conn.on("ready", () => {
      conn.exec(TASKS[input.task], { pty: false }, (error, stream) => {
        if (error) return finish(reject, new Error("Perintah diagnostik gagal dijalankan."));
        let stdout = "";
        let stderr = "";
        stream.on("data", chunk => { if (stdout.length < 10000) stdout += chunk.toString("utf8"); });
        stream.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk.toString("utf8"); });
        stream.on("close", code => finish(resolve, {
          success: code === 0,
          task: input.task,
          exit_code: code,
          output: (stdout + (stderr ? "\n" + stderr : "")).slice(0, 10000)
        }));
        stream.on("error", () => finish(reject, new Error("Stream SSH terputus.")));
      });
    });
    conn.connect({
      host: input.host,
      port: input.port,
      username: input.username,
      ...(input.authType === "password" ? { password: input.password } : { privateKey: input.privateKey }),
      readyTimeout: 10000,
      keepaliveInterval: 5000,
      hostVerifier: key => {
        fingerprint = fingerprintOf(key);
        return Boolean(input.hostKeyFingerprint && input.hostKeyFingerprint === fingerprint);
      }
    });
  });
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });

  try {
    if (!await verifyOwner(req)) return send(res, 403, { error: "Hanya akun Owner terverifikasi yang dapat memakai SSH Connect." });
    let body = req.body || {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { return send(res, 400, { error: "JSON tidak valid." }); }
    }
    const host = String(body.host || "").trim().toLowerCase();
    const username = String(body.username || "").trim();
    const task = String(body.task || "status");
    const authType = body.authType === "privateKey" ? "privateKey" : "password";
    const port = Number(body.port || 22);
    if (!Object.prototype.hasOwnProperty.call(TASKS, task)) return send(res, 400, { error: "Tugas diagnostik tidak diizinkan." });
    if (!Number.isInteger(port) || port < 1 || port > 65535) return send(res, 400, { error: "Port SSH tidak valid." });
    if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(username)) return send(res, 400, { error: "Username SSH tidak valid." });
    if (authType === "password" && (typeof body.password !== "string" || body.password.length < 1 || body.password.length > 1024)) return send(res, 400, { error: "Password SSH tidak valid." });
    if (authType === "privateKey" && (typeof body.privateKey !== "string" || body.privateKey.length < 100 || body.privateKey.length > 20000)) return send(res, 400, { error: "Private key tidak valid atau terlalu besar." });
    if (body.hostKeyFingerprint && !/^SHA256:[A-Za-z0-9+/]{20,}=?$/.test(String(body.hostKeyFingerprint))) return send(res, 400, { error: "Fingerprint host key tidak valid." });

    await resolvePublicHost(host);
    const result = await runSSH({
      host, port, username, task, authType,
      password: body.password,
      privateKey: body.privateKey,
      hostKeyFingerprint: String(body.hostKeyFingerprint || "")
    });
    return send(res, 200, result);
  } catch (error) {
    if (error.code === "HOST_KEY_CONFIRM" && error.fingerprint) {
      return send(res, 409, {
        error: "Periksa fingerprint host key ini lewat konsol/provider VPS sebelum menyetujuinya.",
        host_key_fingerprint: error.fingerprint,
        requires_host_key_confirmation: true
      });
    }
    console.error("SSH Connect error:", error.message);
    return send(res, 400, { error: error.message || "SSH request gagal." });
  }
};