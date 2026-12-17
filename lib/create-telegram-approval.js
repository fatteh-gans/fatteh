const crypto = require("crypto");

function config() {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) throw new Error("Supabase approval configuration is missing.");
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
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(data?.message || "Supabase approval error: " + response.status);
  return data;
}
async function sendTelegram(text, rowId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!token || !chatId) throw new Error("Telegram bot is not configured.");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: text + "\n\nID: " + rowId + "\nBerlaku 10 menit. Hanya Owner yang dapat memutuskan.",
      reply_markup: { inline_keyboard: [[
        { text: "✅ SETUJUI", callback_data: "approval:yes:" + rowId },
        { text: "❌ TOLAK", callback_data: "approval:no:" + rowId }
      ]] }
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram notification failed.");
  return data.result;
}
module.exports = async function createTelegramApproval(user, actionType, payload, summary) {
  if (!user?.id || !["github", "vps"].includes(actionType)) throw new Error("Invalid approval identity or action.");
  const serialized = JSON.stringify(payload);
  if (!serialized || serialized.length > 18000) throw new Error("Approval payload is invalid or too large.");
  const rows = await db("darksoul_action_approvals", {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ user_id: user.id, action_type: actionType, payload, status: "pending" })
  });
  const row = rows?.[0];
  if (!row?.id) throw new Error("Approval record could not be created.");
  try {
    const message = await sendTelegram(
      "🔐 DARKSOUL · PERSETUJUAN EKSEKUSI\n\n" + String(summary || "Permintaan tindakan").slice(0, 500) +
      "\n\nJenis: " + actionType.toUpperCase(),
      row.id
    );
    await db("darksoul_action_approvals?id=eq." + encodeURIComponent(row.id), {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ telegram_message_id: message.message_id })
    });
  } catch (error) {
    await db("darksoul_action_approvals?id=eq." + encodeURIComponent(row.id), {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "failed", result: { error: "Telegram notification failed." } })
    }).catch(() => {});
    throw error;
  }
  return { approval_id: row.id, status: "pending", expires_at: row.expires_at };
};
