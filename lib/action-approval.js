const crypto = require("crypto");

function send(res, status, data) { return res.status(status).json(data); }
function config() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) throw new Error("Supabase server configuration is missing.");
  return { url, key };
}
async function db(path, options = {}) {
  const { url, key } = config();
  const response = await fetch(url + "/rest/v1/" + path, {
    ...options,
    headers: { apikey: key, Authorization: "Bearer " + key,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}) }
  });
  const raw = await response.text();
  let data = null; try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(data?.message || "Database request failed: " + response.status);
  return data;
}
async function authUser(req) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { url } = config();
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
  if (!key) throw new Error("Supabase publishable key is missing.");
  const response = await fetch(url + "/auth/v1/user", { headers: { apikey: key, Authorization: "Bearer " + token } });
  const user = await response.json().catch(() => ({}));
  const ownerEmail = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
  return response.ok && user.id && user.email_confirmed_at && ownerEmail && String(user.email || "").toLowerCase() === ownerEmail ? user : null;
}
async function telegram(method, payload) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!token || !chatId) throw new Error("Telegram bot is not configured.");
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, ...payload })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram notification failed.");
  return data.result;
}
function safeJson(value, max = 18000) {
  const text = JSON.stringify(value);
  if (text.length > max) throw new Error("Approval payload is too large.");
  return value;
}
module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST" && req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  try {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: "Login required." });
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const actionType = String(body.action_type || "");
      if (!["github", "vps"].includes(actionType)) return send(res, 400, { error: "Invalid action type." });
      const payload = safeJson(body.payload);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return send(res, 400, { error: "Invalid payload." });
      const rows = await db("darksoul_action_approvals", {
        method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ user_id: user.id, action_type: actionType, payload, status: "pending" })
      });
      const row = rows?.[0];
      if (!row?.id) throw new Error("Approval request could not be created.");
      const summary = String(body.summary || (actionType === "github" ? "Perubahan repository GitHub" : "Perintah VPS")).slice(0, 500);
      let message;
      try {
        message = await telegram("sendMessage", {
          text: "🔐 DARKSOUL · PERSETUJUAN EKSEKUSI\n\n" + summary +
            "\n\nJenis: " + actionType.toUpperCase() +
            "\nID: " + row.id +
            "\nBerlaku 10 menit. Hanya Owner yang dapat memutuskan.",
          reply_markup: { inline_keyboard: [[
            { text: "✅ SETUJUI", callback_data: "approval:yes:" + row.id },
            { text: "❌ TOLAK", callback_data: "approval:no:" + row.id }
          ]] }
        });
      } catch (error) {
        await db("darksoul_action_approvals?id=eq." + encodeURIComponent(row.id), {
          method: "PATCH", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ status: "failed", result: { error: "Telegram notification failed." } })
        });
        throw error;
      }
      await db("darksoul_action_approvals?id=eq." + encodeURIComponent(row.id), {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ telegram_message_id: message.message_id })
      });
      return send(res, 201, { success: true, approval_id: row.id, status: "pending", expires_at: row.expires_at });
    }
    const id = String(req.query?.id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return send(res, 400, { error: "Invalid approval id." });
    const rows = await db("darksoul_action_approvals?select=id,action_type,status,created_at,expires_at,decided_at,result&id=eq." + encodeURIComponent(id) + "&user_id=eq." + encodeURIComponent(user.id) + "&limit=1");
    if (!rows?.length) return send(res, 404, { error: "Approval not found." });
    return send(res, 200, { approval: rows[0] });
  } catch (error) {
    console.error("DarkSoul approval API:", error.message);
    return send(res, 500, { error: error.message || "Approval service failed." });
  }
};
