const crypto = require("crypto");

function send(res, status, data) {
  return res.status(status).json(data);
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Konfigurasi Supabase belum lengkap.");
  return { url: url.replace(/\/+$/, ""), key };
}

async function supabaseRequest(path, options = {}) {
  const { url, key } = getSupabaseConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) throw new Error(data?.message || `Supabase HTTP ${response.status}`);
  return data;
}

async function supportInsertMessage(conversationId, message) {
  await supabaseRequest("support_messages", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      conversation_id: conversationId,
      sender: "owner",
      message: message.trim(),
      read_by_owner: true,
      read_by_visitor: false
    })
  });
  await supabaseRequest(`support_conversations?id=eq.${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ updated_at: new Date().toISOString(), last_sender: "owner" })
  });
}

async function telegramSend(token, chatId, text) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram API gagal.");
}

module.exports = async (req, res) => {
  if (req.method === "GET") {
    const checks = {
      botToken: Boolean(process.env.TELEGRAM_BOT_TOKEN),
      adminChatId: Boolean(process.env.TELEGRAM_ADMIN_CHAT_ID),
      webhookSecret: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
      supabaseUrl: Boolean(process.env.SUPABASE_URL),
      supabaseSecret: Boolean(process.env.SUPABASE_SECRET_KEY)
    };
    const ready = Object.values(checks).every(Boolean);
    return send(res, ready ? 200 : 503, {
      service: "DarkSoul AI Telegram Customer Service",
      status: ready ? "configured" : "missing_configuration",
      checks,
      webhookEndpoint: "https://fatteh.vercel.app/api/telegram-cs",
      note: "This check confirms server configuration only; Telegram webhook registration is verified by successful bot message delivery."
    });
  }

  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });

  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET || "";
  const receivedSecret = req.headers["x-telegram-bot-api-secret-token"] || "";
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    return send(res, 401, { error: "Unauthorized." });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const adminChatId = String(process.env.TELEGRAM_ADMIN_CHAT_ID || "");
  if (!token || !adminChatId) return send(res, 500, { error: "Konfigurasi bot belum lengkap." });

  try {
    let update = req.body || {};
    if (typeof update === "string") update = JSON.parse(update);
    const message = update.message;
    if (!message?.text || !message?.chat?.id) return send(res, 200, { ok: true });

    const chatId = String(message.chat.id);
    if (chatId !== adminChatId) return send(res, 200, { ok: true });
    if (!message.reply_to_message?.message_id) {
      const rawText = String(message.text || "").trim();
      const commandToken = (rawText.split(/\s+/, 1)[0] || "").split("@")[0].toLowerCase();

      if (commandToken === "/pemberitahuan" || commandToken === "/notice") {
        const announcement = rawText.replace(/^\/[^\s]+(?:@[^\s]+)?\s*/i, "").trim().slice(0, 700);
        if (!announcement) {
          await telegramSend(token, chatId, "Format: /pemberitahuan isi pengumuman\nContoh: /pemberitahuan Website sedang dalam pemeliharaan.");
          return send(res, 200, { ok: true });
        }
        await supabaseRequest("site_announcements?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({
            id: 1,
            message: announcement,
            active: true,
            updated_at: new Date().toISOString()
          })
        });
        await telegramSend(token, chatId, "✅ Pemberitahuan DarkSoul berhasil diperbarui dan akan tampil di website.");
        return send(res, 200, { ok: true });
      }

      if (commandToken === "/hapus_pemberitahuan" || commandToken === "/clear_notice") {
        await supabaseRequest("site_announcements?id=eq.1", {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ message: "", active: false, updated_at: new Date().toISOString() })
        });
        await telegramSend(token, chatId, "🗑️ Pemberitahuan website sudah dihapus.");
        return send(res, 200, { ok: true });
      }

      const command = rawText.split("@")[0].toLowerCase();
      if (command === "/start") {
        await telegramSend(token, chatId, "Bot DarkSoul aktif.\nPerintah:\n/online = matikan balasan otomatis CS\n/offline = aktifkan balasan otomatis CS\n/pemberitahuan isi pesan = ubah pengumuman website\n/hapus_pemberitahuan = hapus pengumuman");
        return send(res, 200, { ok: true });
      }
      if (command === "/online" || command === "/offline") {
        const ownerStatus = command === "/online" ? "online" : "offline";
        await supabaseRequest("support_settings?id=eq.1", {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ owner_status: ownerStatus, updated_at: new Date().toISOString() })
        });
        await telegramSend(
          token,
          chatId,
          ownerStatus === "online"
            ? "🟢 Status Owner ONLINE. Balasan otomatis dimatikan."
            : "⚪ Status Owner OFFLINE. Balasan otomatis diaktifkan."
        );
        return send(res, 200, { ok: true });
      }
      return send(res, 200, { ok: true });
    }

    const replyId = Number(message.reply_to_message.message_id);
    if (!Number.isSafeInteger(replyId)) return send(res, 200, { ok: true });

    const params = new URLSearchParams({
      select: "conversation_id",
      telegram_chat_id: `eq.${chatId}`,
      telegram_message_id: `eq.${replyId}`,
      limit: "1"
    });
    const mappings = await supabaseRequest(`support_telegram_messages?${params}`);
    const conversationId = mappings?.[0]?.conversation_id;
    const reply = String(message.text || "").trim().slice(0, 2000);
    if (!conversationId || !reply) {
      await telegramSend(token, chatId, "Pesan acuan tidak ditemukan. Balas langsung notifikasi Customer Service yang terbaru.");
      return send(res, 200, { ok: true });
    }

    await supportInsertMessage(conversationId, reply);
    await telegramSend(token, chatId, "✅ Balasan terkirim ke pelanggan melalui website.");
    return send(res, 200, { ok: true });
  } catch (error) {
    console.error("Telegram CS webhook:", error.message);
    return send(res, 500, { error: "Webhook gagal memproses pesan." });
  }
};
