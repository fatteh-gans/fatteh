const crypto = require("crypto");
const consumeApproval = require("../lib/consume-approval");

const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
];

const ALLOWED_TASKS = new Set(["status", "disk", "memory", "processes", "pwd", "list_projects", "tools", "cpu", "network", "ports", "agent_logs", "docker", "services", "create_project", "update_project", "inspect_project", "preview_project"]);

function send(res, status, data) {
  return res.status(status).json(data);
}

function config() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) throw new Error("Konfigurasi Supabase server belum lengkap.");
  return { url, key };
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
  if (!response.ok) {
    console.error("VPS database error:", response.status, data);
    throw new Error(data?.message || data?.hint || "Permintaan database gagal.");
  }
  return data;
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

async function verifyOwner(req) {
  const token = bearer(req);
  if (!token) return false;
  const { url } = config();
  const publishable = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
  const ownerEmail = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!publishable || !ownerEmail) throw new Error("Konfigurasi autentikasi Owner belum lengkap.");
  const response = await fetch(url + "/auth/v1/user", {
    headers: { apikey: publishable, Authorization: "Bearer " + token }
  });
  const user = await response.json().catch(() => ({}));
  return Boolean(response.ok && user.id && user.email_confirmed_at &&
    String(user.email || "").toLowerCase() === ownerEmail);
}

function verifyAgent(req) {
  const expected = process.env.VPS_AGENT_TOKEN || "";
  if (!expected || !constantTimeEqual(bearer(req), expected)) {
    const error = new Error("Autentikasi agent VPS gagal.");
    error.status = 401;
    throw error;
  }
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });

  try {
    let body = req.body || {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { return send(res, 400, { error: "JSON tidak valid." }); }
    }

    if (body.action === "agent_claim" || body.action === "agent_complete") {
      verifyAgent(req);
      const agentId = String(body.agent_id || "").slice(0, 64);
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(agentId)) {
        return send(res, 400, { error: "ID agent tidak valid." });
      }

      if (body.action === "agent_claim") {
        const rows = await db("rpc/claim_next_vps_command", {
          method: "POST",
          body: JSON.stringify({ p_agent_id: agentId })
        });
        return send(res, 200, { command: Array.isArray(rows) ? (rows[0] || null) : rows || null });
      }

      const id = Number(body.id);
      if (!Number.isSafeInteger(id) || id <= 0) return send(res, 400, { error: "ID perintah tidak valid." });
      const state = body.success === true ? "completed" : "failed";
      const result = body.result && typeof body.result === "object" ? body.result : null;
      const errorText = typeof body.error === "string" ? body.error.slice(0, 1000) : null;
      const rows = await db(
        "vps_commands?id=eq." + id + "&agent_id=eq." + encodeURIComponent(agentId) + "&status=eq.claimed",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            status: state,
            result,
            error: state === "failed" ? (errorText || "Agent gagal menjalankan tugas.") : null,
            finished_at: new Date().toISOString()
          })
        }
      );
      if (!Array.isArray(rows) || rows.length !== 1) {
        return send(res, 409, { error: "Perintah tidak ditemukan, bukan milik agent ini, atau sudah selesai." });
      }
      return send(res, 200, { success: true });
    }

    if (body.action === "enqueue") {
      if (!await verifyOwner(req)) return send(res, 403, { error: "Hanya akun Owner terverifikasi yang dapat mengirim perintah VPS." });
      const task = String(body.task || "");
      if (!ALLOWED_TASKS.has(task)) return send(res, 400, { error: "Tugas VPS tidak diizinkan." });
      let payload = {};
      if (["create_project", "update_project", "inspect_project", "preview_project"].includes(task)) {
        const projectName = String(body.project_name || "");
        if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(projectName)) {
          return send(res, 400, { error: "Nama project harus 2-40 karakter: huruf kecil, angka, - atau _." });
        }
        payload = { project_name: projectName };
        if (task !== "inspect_project" && task !== "preview_project") {
          const files = body.files;
          if (!Array.isArray(files) || files.length < 1 || files.length > 40) {
            return send(res, 400, { error: "Project harus berisi 1-40 file." });
          }
          let total = 0;
          const safeFiles = [];
          for (const file of files) {
            const path = String(file?.path || "");
            const content = file?.content;
            if (!path || path.length > 160 || path.startsWith("/") ||
                path.split("/").some(part => !part || part === "." || part === "..") ||
                /(^|\/)(\.env(?:\..*)?|.*\.(?:pem|key)|secrets?|credentials?|\.git)(\/|$)/i.test(path) ||
                typeof content !== "string" || content.length > 100000) {
              return send(res, 400, { error: "Path atau isi file project tidak aman atau terlalu besar." });
            }
            total += Buffer.byteLength(content, "utf8");
            safeFiles.push({ path, content });
          }
          if (total > 1000000) return send(res, 400, { error: "Total ukuran project maksimal 1 MB." });
          payload.files = safeFiles;
          payload.replace = task === "update_project" && body.replace === true;
          if (task === "update_project" && !payload.replace) {
            return send(res, 400, { error: "Update project memerlukan persetujuan replace eksplisit." });
          }
        }
      }
      await consumeApproval(req, "vps", body);
      const rows = await db("vps_commands", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          action: task,
          payload,
          status: "pending",
          expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString()
        })
      });
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row?.id) throw new Error("Perintah tidak berhasil masuk antrean.");
      return send(res, 200, { success: true, command_id: row.id, status: row.status });
    }

    if (body.action === "list") {
      if (!await verifyOwner(req)) return send(res, 403, { error: "Hanya Owner terverifikasi yang dapat melihat antrean VPS." });
      const rows = await db("vps_commands?select=id,action,status,result,error,agent_id,created_at,claimed_at,finished_at&order=created_at.desc&limit=20");
      return send(res, 200, { commands: rows });
    }

    return send(res, 400, { error: "Aksi VPS tidak dikenal." });
  } catch (error) {
    console.error("VPS API error:", error);
    return send(res, error.status || 500, { error: error.message || "Terjadi kesalahan pada VPS API." });
  }
};
