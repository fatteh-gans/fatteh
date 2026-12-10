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

async function telegramCall(token, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram ${method} gagal.`);
  return data.result;
}

async function telegramSend(token, chatId, text, replyMarkup) {
  const payload = { chat_id: chatId, text };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return telegramCall(token, "sendMessage", payload);
}

async function telegramEdit(token, chatId, messageId, text, replyMarkup) {
  const payload = { chat_id: chatId, message_id: messageId, text };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return telegramCall(token, "editMessageText", payload);
}

async function getSettings() {
  const rows = await supabaseRequest("bot_control_settings?select=*&id=eq.1&limit=1");
  return rows?.[0] || {
    ai_enabled: true, ai_mode: "santai", ai_persona: "",
    gemini_model: "", maintenance_mode: false
  };
}

async function updateSettings(patch) {
  await supabaseRequest("bot_control_settings?id=eq.1", {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
  });
}

async function setNotice(message, active = true) {
  await supabaseRequest("site_announcements?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      id: 1, message: String(message || "").slice(0, 700),
      active, updated_at: new Date().toISOString()
    })
  });
}

async function telegramReplyToVisitor(token, chatId, replyId, text) {
  const params = new URLSearchParams({
    select: "conversation_id",
    telegram_chat_id: `eq.${chatId}`,
    telegram_message_id: `eq.${replyId}`,
    limit: "1"
  });
  const mappings = await supabaseRequest(`support_telegram_messages?${params}`);
  const conversationId = mappings?.[0]?.conversation_id;
  const reply = String(text || "").trim().slice(0, 2000);
  if (!conversationId || !reply) {
    await telegramSend(token, chatId, "Pesan acuan tidak ditemukan. Balas langsung notifikasi Customer Service yang terbaru.");
    return;
  }
  await supportInsertMessage(conversationId, reply);
  await telegramSend(token, chatId, "✅ Balasan terkirim ke pelanggan melalui website.");
}

const MAIN_MENU = {
  inline_keyboard: [
    [{ text: "🤖 AI Control", callback_data: "menu:ai" }, { text: "🌐 Website", callback_data: "menu:web" }],
    [{ text: "📦 Update Manager", callback_data: "menu:update" }, { text: "💬 Customer Service", callback_data: "menu:cs" }],
    [{ text: "📊 System Monitor", callback_data: "menu:monitor" }]
  ]
};

async function menuText(section) {
  if (section === "ai") {
    const s = await getSettings();
    return {
      text: [
        "🤖 AI CONTROL",
        "Status: " + (s.ai_enabled ? "🟢 AKTIF" : "🔴 NONAKTIF"),
        "Mode: " + s.ai_mode,
        "Model: " + (s.gemini_model || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"),
        "Persona tambahan: " + (s.ai_persona ? s.ai_persona.slice(0, 180) : "Belum diatur"),
        "",
        "Ubah mode lewat tombol. Untuk persona: /persona isi persona baru",
        "Untuk model: /model gemini-3.5-flash-lite"
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: s.ai_enabled ? "⏸ Nonaktifkan AI" : "▶️ Aktifkan AI", callback_data: "ai:toggle" }],
        [{ text: "Santai", callback_data: "ai:mode:santai" }, { text: "Formal", callback_data: "ai:mode:formal" }],
        [{ text: "Guru", callback_data: "ai:mode:guru" }, { text: "Cuek", callback_data: "ai:mode:cuek" }],
        [{ text: "♻️ Reset persona", callback_data: "ai:persona:reset" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "web") {
    const s = await getSettings();
    const notices = await supabaseRequest("site_announcements?select=message,active&id=eq.1&limit=1");
    const n = notices?.[0];
    return {
      text: [
        "🌐 WEBSITE CONTROL",
        "Website: fattsxion.my.id",
        "Update Center: fatteh-gans.github.io/panel/",
        "Status: " + (s.maintenance_mode ? "🟠 MAINTENANCE" : "🟢 ONLINE"),
        "Pengumuman: " + (n?.active ? String(n.message).slice(0, 250) : "Tidak ada"),
        "",
        "Kirim /notice isi pengumuman untuk memasang pengumuman.",
        "Kirim /clear_notice untuk menghapusnya."
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: s.maintenance_mode ? "🟢 Matikan maintenance" : "🟠 Aktifkan maintenance", callback_data: "web:maintenance" }],
        [{ text: "🗑 Hapus pengumuman", callback_data: "web:clear" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "update") {
    let releaseText = "Belum dapat mengambil data rilis GitHub.";
    try {
      const response = await fetch("https://api.github.com/repos/fatteh-gans/panel/releases/latest", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "DarkSoul-AI-Control-Center" }
      });
      if (response.status === 404) releaseText = "Belum ada GitHub Release yang dipublikasikan.";
      else if (response.ok) {
        const r = await response.json();
        const apk = (r.assets || []).find(a => String(a.name || "").toLowerCase().endsWith(".apk"));
        releaseText = [
          "Versi: " + (r.tag_name || r.name || "Tidak diketahui"),
          "Tanggal: " + (r.published_at || "Tidak tersedia"),
          "APK: " + (apk ? apk.name + " (" + (apk.size / 1048576).toFixed(1) + " MB)" : "Belum dilampirkan"),
          "Rilis: " + (r.html_url || "Tidak tersedia")
        ].join("\n");
      } else releaseText = "GitHub merespons HTTP " + response.status + ".";
    } catch (error) {
      releaseText = "Pemeriksaan GitHub gagal: " + String(error.message).slice(0, 120);
    }
    return {
      text: "📦 UPDATE MANAGER\nRepository: fatteh-gans/panel\n\n" + releaseText +
        "\n\nPublikasikan APK melalui GitHub Releases. Panel akan mengambil rilis terbaru secara otomatis.",
      keyboard: { inline_keyboard: [
        [{ text: "🔄 Periksa lagi", callback_data: "menu:update" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "cs") {
    const rows = await supabaseRequest("support_settings?select=owner_status&id=eq.1&limit=1");
    const status = rows?.[0]?.owner_status || "offline";
    const open = await supabaseRequest("support_conversations?select=id&status=eq.open");
    return {
      text: [
        "💬 CUSTOMER SERVICE",
        "Owner: " + (status === "online" ? "🟢 ONLINE" : "⚪ OFFLINE"),
        "Percakapan terbuka: " + (Array.isArray(open) ? open.length : 0),
        "",
        "Balas notifikasi pesan pelanggan menggunakan fitur Reply Telegram."
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: "🟢 Online", callback_data: "cs:online" }, { text: "⚪ Offline", callback_data: "cs:offline" }],
        [{ text: "🔄 Muat ulang", callback_data: "menu:cs" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "monitor") {
    const checks = {
      Telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ADMIN_CHAT_ID && process.env.TELEGRAM_WEBHOOK_SECRET),
      Supabase: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY),
      Gemini: Boolean(process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY_1),
      GitHub: Boolean(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_INSTALLATION_ID && process.env.GITHUB_APP_PRIVATE_KEY)
    };
    let database = "❌ Tidak terhubung";
    try {
      await getSettings();
      database = "🟢 Terhubung";
    } catch {}
    return {
      text: [
        "📊 SYSTEM MONITOR",
        "API: 🟢 Berjalan",
        "Database: " + database,
        ...Object.entries(checks).map(([name, ok]) => name + ": " + (ok ? "🟢 Konfigurasi ada" : "🔴 Belum dikonfigurasi")),
        "Waktu server: " + new Date().toISOString()
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: "🔄 Periksa lagi", callback_data: "menu:monitor" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  return {
    text: "🖤 DARKSOUL AI CONTROL CENTER\nPilih bagian yang ingin dikelola.",
    keyboard: MAIN_MENU
  };
}

async function showMenu(token, chatId, messageId, section) {
  const view = await menuText(section);
  if (messageId) {
    await telegramEdit(token, chatId, messageId, view.text, view.keyboard);
  } else {
    await telegramSend(token, chatId, view.text, view.keyboard);
  }
}

async function handleCallback(token, callback) {
  const chatId = String(callback.message?.chat?.id || "");
  if (chatId !== String(process.env.TELEGRAM_ADMIN_CHAT_ID || "")) return;
  const data = String(callback.data || "");
  const messageId = callback.message?.message_id;
  try {
    if (data.startsWith("menu:")) {
      await showMenu(token, chatId, messageId, data.slice(5));
    } else if (data === "ai:toggle") {
      const s = await getSettings();
      await updateSettings({ ai_enabled: !s.ai_enabled });
      await showMenu(token, chatId, messageId, "ai");
    } else if (data.startsWith("ai:mode:")) {
      const mode = data.split(":")[2];
      if (["santai", "formal", "guru", "cuek"].includes(mode)) await updateSettings({ ai_mode: mode });
      await showMenu(token, chatId, messageId, "ai");
    } else if (data === "ai:persona:reset") {
      await updateSettings({ ai_persona: "" });
      await showMenu(token, chatId, messageId, "ai");
    } else if (data === "web:maintenance") {
      const s = await getSettings();
      await updateSettings({ maintenance_mode: !s.maintenance_mode });
      await showMenu(token, chatId, messageId, "web");
    } else if (data === "web:clear") {
      await setNotice("", false);
      await showMenu(token, chatId, messageId, "web");
    } else if (data === "cs:online" || data === "cs:offline") {
      const ownerStatus = data.endsWith("online") ? "online" : "offline";
      await supabaseRequest("support_settings?id=eq.1", {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ owner_status: ownerStatus, updated_at: new Date().toISOString() })
      });
      await showMenu(token, chatId, messageId, "cs");
    }
    await telegramCall(token, "answerCallbackQuery", { callback_query_id: callback.id });
  } catch (error) {
    await telegramCall(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: String(error.message || "Aksi gagal").slice(0, 180),
      show_alert: true
    }).catch(() => {});
  }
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
    let webhook = { registered: false, status: "not_checked" };
    if (checks.botToken) {
      try {
        const infoResponse = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getWebhookInfo`);
        const info = await infoResponse.json().catch(() => ({}));
        const webhookUrl = String(info.result?.url || "");
        webhook = {
          registered: Boolean(info.ok && webhookUrl === "https://fatteh.vercel.app/api/telegram-cs"),
          status: webhookUrl ? "registered_to_endpoint" : "not_registered",
          pendingUpdates: Number(info.result?.pending_update_count || 0)
        };
      } catch {
        webhook = { registered: false, status: "check_failed" };
      }
    }
    return send(res, ready ? 200 : 503, {
      service: "DarkSoul AI Telegram Control Center",
      status: ready ? "configured" : "missing_configuration",
      checks,
      webhookEndpoint: "https://fatteh.vercel.app/api/telegram-cs",
      webhook,
      note: "Configuration and Telegram webhook registration status; send /menu to test bot interaction."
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

    if (update.callback_query) {
      if (String(update.callback_query.message?.chat?.id || "") === adminChatId) {
        await handleCallback(token, update.callback_query);
      }
      return send(res, 200, { ok: true });
    }

    const message = update.message;
    if (!message?.text || !message?.chat?.id) return send(res, 200, { ok: true });
    const chatId = String(message.chat.id);
    if (chatId !== adminChatId) return send(res, 200, { ok: true });

    if (message.reply_to_message?.message_id) {
      await telegramReplyToVisitor(token, chatId, Number(message.reply_to_message.message_id), message.text);
      return send(res, 200, { ok: true });
    }

    const rawText = String(message.text || "").trim();
    const commandToken = (rawText.split(/\s+/, 1)[0] || "").split("@")[0].toLowerCase();
    const args = rawText.replace(/^\/[^\s]+(?:@[^\s]+)?\s*/i, "").trim();

    if (["/start", "/menu", "/panel"].includes(commandToken)) {
      await showMenu(token, chatId, null, "home");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/online" || commandToken === "/offline") {
      const ownerStatus = commandToken === "/online" ? "online" : "offline";
      await supabaseRequest("support_settings?id=eq.1", {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ owner_status: ownerStatus, updated_at: new Date().toISOString() })
      });
      await telegramSend(token, chatId, ownerStatus === "online"
        ? "🟢 Status Owner ONLINE. Balasan otomatis dimatikan."
        : "⚪ Status Owner OFFLINE. Balasan otomatis diaktifkan.");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/notice" || commandToken === "/pemberitahuan") {
      if (!args) {
        await telegramSend(token, chatId, "Format: /notice isi pengumuman");
      } else {
        await setNotice(args, true);
        await telegramSend(token, chatId, "✅ Pengumuman berhasil diperbarui.");
      }
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/clear_notice" || commandToken === "/hapus_pemberitahuan") {
      await setNotice("", false);
      await telegramSend(token, chatId, "🗑️ Pengumuman dihapus.");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/persona") {
      if (!args) {
        await telegramSend(token, chatId, "Format: /persona Persona baru untuk DarkSoul AI");
      } else {
        await updateSettings({ ai_persona: args.slice(0, 500) });
        await telegramSend(token, chatId, "✅ Persona AI diperbarui.");
      }
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/model") {
      if (!/^gemini-[a-z0-9.-]{3,70}$/i.test(args)) {
        await telegramSend(token, chatId, "Format: /model gemini-3.5-flash-lite");
      } else {
        await updateSettings({ gemini_model: args });
        await telegramSend(token, chatId, "✅ Model pilihan disimpan: " + args);
      }
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/maintenance_on" || commandToken === "/maintenance_off") {
      await updateSettings({ maintenance_mode: commandToken === "/maintenance_on" });
      await telegramSend(token, chatId, commandToken.endsWith("_on")
        ? "🟠 Mode maintenance website aktif."
        : "🟢 Mode maintenance website dimatikan.");
      return send(res, 200, { ok: true });
    }

    return send(res, 200, { ok: true });
  } catch (error) {
    console.error("Telegram control webhook:", error.message);
    return send(res, 500, { error: "Webhook gagal memproses pesan." });
  }
};
