"use strict";

const sshAgent = require("../lib/ssh-agent");

const ORIGINS = new Set([
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
]);

function send(res, status, data) { return res.status(status).json(data); }
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}
async function verifyOwner(req) {
  const token = bearer(req);
  const url = String(process.env.SUPABASE_URL || "").replace(/\\/+$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
  const ownerEmail = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!token || !url || !key || !ownerEmail) return null;
  const response = await fetch(url + "/auth/v1/user", { headers: { apikey: key, Authorization: "Bearer " + token } });
  const user = await response.json().catch(() => ({}));
  return response.ok && user.id && user.email_confirmed_at && String(user.email || "").toLowerCase() === ownerEmail ? user : null;
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  try {
    const user = await verifyOwner(req);
    if (!user) return send(res, 403, { error: "Hanya Owner terverifikasi yang dapat mengelola koneksi SSH." });
    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { return send(res, 400, { error: "JSON tidak valid." }); } }
    if (body.action === "save") return send(res, 200, await sshAgent.saveCredentials(user.id, body));
    if (body.action === "status") return send(res, 200, await sshAgent.connectionStatus(user.id));
    if (body.action === "delete") return send(res, 200, await sshAgent.deleteConnection(user.id));
    if (body.action === "execute") {
      const result = await sshAgent.runTask(user.id, String(body.task || ""));
      return send(res, 200, result);
    }
    return send(res, 400, { error: "Aksi SSH tidak dikenal." });
  } catch (error) {
    console.error("SSH Agent error:", error.message);
    return send(res, 400, { error: error.message || "Permintaan SSH gagal." });
  }
};
