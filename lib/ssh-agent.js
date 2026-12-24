"use strict";

const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const { Client } = require("ssh2");

const TASKS = Object.freeze({
  status: "printf '%s\\n' 'HOST'; hostname; printf '%s\\n' 'OS'; . /etc/os-release 2>/dev/null && printf '%s %s\\n' \"$NAME\" \"$VERSION\"; printf '%s\\n' 'UPTIME'; uptime -p",
  disk: "df -h",
  memory: "free -h",
  processes: "ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 15",
  ports: "ss -tuln | head -n 35",
  tools: "for x in python3 node npm git docker nginx; do command -v \"$x\" 2>/dev/null || true; done",
  services: "systemctl --no-pager --type=service --state=running 2>/dev/null | head -n 30"
});

function config() {
  const url = String(process.env.SUPABASE_URL || "").replace(/\\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  const secret = process.env.SSH_CREDENTIALS_ENCRYPTION_KEY || "";
  if (!url || !key) throw new Error("Konfigurasi Supabase server belum lengkap.");
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error("SSH_CREDENTIALS_ENCRYPTION_KEY harus berisi 64 karakter hex (32 byte).");
  return { url, key, secret: Buffer.from(secret, "hex") };
}

async function db(path, options = {}) {
  const { url, key } = config();
  const response = await fetch(url + "/rest/v1/" + path, {
    ...options,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error("Database SSH gagal: " + (data?.message || data?.hint || response.status));
  return data;
}

function encrypt(value) {
  const { secret } = config();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}

function decrypt(value) {
  const { secret } = config();
  const parts = String(value || "").split(".");
  if (parts.length !== 3) throw new Error("Data kredensial SSH rusak.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secret, Buffer.from(parts[0], "base64"));
  decipher.setAuthTag(Buffer.from(parts[1], "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[2], "base64")), decipher.final()]).toString("utf8"));
}

function isPublicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a,b] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0));
}

async function validateHost(host) {
  if (!host || host.length > 253 || /[^a-z0-9.-]/i.test(host)) throw new Error("Host VPS tidak valid.");
  const rows = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!rows.length || rows.some(row => !isPublicIPv4(row.address))) throw new Error("Host harus mengarah hanya ke IPv4 publik.");
  return rows[0].address;
}

async function saveCredentials(userId, input) {
  const host = String(input.host || "").trim().toLowerCase();
  const username = String(input.username || "").trim();
  const port = Number(input.port || 22);
  const authType = input.authType === "privateKey" ? "privateKey" : "password";
  const credential = authType === "password" ? input.password : input.privateKey;
  const fingerprint = String(input.hostKeyFingerprint || "");
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(username)) throw new Error("Username SSH tidak valid.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port SSH tidak valid.");
  if (authType === "password" && (typeof credential !== "string" || credential.length < 1 || credential.length > 1024)) throw new Error("Password SSH tidak valid.");
  if (authType === "privateKey" && (typeof credential !== "string" || credential.length < 100 || credential.length > 20000)) throw new Error("Private key SSH tidak valid.");
  if (!/^SHA256:[A-Za-z0-9+/]{20,}=?$/.test(fingerprint)) throw new Error("Fingerprint host key SHA256 wajib diverifikasi sebelum menyimpan koneksi.");
  await validateHost(host);
  const encrypted = encrypt({ authType, credential });
  await db("ssh_connections?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: userId, host, port, username, encrypted_auth: encrypted, host_key_fingerprint: fingerprint, updated_at: new Date().toISOString() })
  });
  return { success: true, host, port, username, authType };
}

async function getConnection(userId) {
  const rows = await db("ssh_connections?select=host,port,username,encrypted_auth,host_key_fingerprint&user_id=eq." + encodeURIComponent(userId) + "&limit=1");
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function connectionStatus(userId) {
  const row = await getConnection(userId);
  return row ? { connected: true, host: row.host, port: row.port, username: row.username } : { connected: false };
}

async function deleteConnection(userId) {
  await db("ssh_connections?user_id=eq." + encodeURIComponent(userId), { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return { success: true };
}

function executeSSH(connection, task) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch {}
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("Koneksi SSH timeout (15 detik).")), 15000);
    conn.on("error", () => finish(reject, new Error("SSH gagal. Periksa kredensial, jaringan, dan fingerprint host key.")));
    conn.on("ready", () => conn.exec(TASKS[task], { pty: false }, (error, stream) => {
      if (error) return finish(reject, new Error("Tugas diagnostik gagal dijalankan."));
      let output = "";
      stream.on("data", chunk => { if (output.length < 9000) output += chunk.toString("utf8"); });
      stream.stderr.on("data", chunk => { if (output.length < 10000) output += chunk.toString("utf8"); });
      stream.on("close", code => finish(resolve, { task, success: code === 0, exit_code: code, output: output.slice(0, 10000) }));
      stream.on("error", () => finish(reject, new Error("Koneksi SSH terputus.")));
    }));
    conn.connect({
      host: connection.targetIp || connection.host, port: connection.port, username: connection.username,
      ...(connection.authType === "password" ? { password: connection.credential } : { privateKey: connection.credential }),
      readyTimeout: 12000, keepaliveInterval: 5000,
      hostVerifier: key => "SHA256:" + crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/, "") === connection.host_key_fingerprint
    });
  });
}

async function runTask(userId, task) {
  if (!Object.prototype.hasOwnProperty.call(TASKS, task)) throw new Error("Tugas SSH tidak diizinkan.");
  const row = await getConnection(userId);
  if (!row) throw new Error("VPS belum dikonfigurasi. Simpan koneksi SSH di Pengaturan SSH DarkSoul terlebih dahulu.");
  const auth = decrypt(row.encrypted_auth);
  const targetIp = await validateHost(row.host);
  return executeSSH({ ...row, ...auth, targetIp }, task);
}

module.exports = { saveCredentials, connectionStatus, deleteConnection, runTask, TASKS };
