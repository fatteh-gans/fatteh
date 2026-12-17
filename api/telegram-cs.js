const actionApprovalHandler = require("../lib/action-approval");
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
    gemini_model: "", maintenance_mode: false, website_config: {}
  };
}

async function updateSettings(patch) {
  await supabaseRequest("bot_control_settings?id=eq.1", {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
  });
}

const DEFAULT_WEBSITE_CONFIG = {
  siteName: "DARKSOUL",
  tagline: "ENTER THE DARK · WHERE ANSWERS AWAKEN",
  heroCaption: "WELCOME TO THE DARKSIDE · DARKSOUL AI",
  whatsappUrl: "https://wa.me/6285773060834",
  telegramUrl: "https://t.me/fattehxxyz",
  danaNumber: "0895 0201 2689",
  qrisImageUrl: "https://raw.githubusercontent.com/fatteh-gans/fatteh/main/qris-dana.png",
  videoUrl: "video.mp4",
  channelUrl: "https://whatsapp.com/channel/0029VbCTdaj3LdQcZBgUAH2L",
  footerText: "© 2026 DarkSoul · BORN FROM THE DARK"
};

async function getWebsiteConfig() {
  const settings = await getSettings();
  return { ...DEFAULT_WEBSITE_CONFIG, ...(settings.website_config || {}) };
}

function validHttpsUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function updateWebsiteField(field, value) {
  const aliases = {
    title: "siteName", tagline: "tagline", caption: "heroCaption",
    whatsapp: "whatsappUrl", telegram: "telegramUrl", dana: "danaNumber",
    qris: "qrisImageUrl", video: "videoUrl", channel: "channelUrl", footer: "footerText"
  };
  const key = aliases[field];
  if (!key) throw new Error("Field tidak dikenal. Gunakan title, tagline, caption, whatsapp, telegram, dana, qris, video, channel, atau footer.");
  const text = String(value || "").trim();
  if (!text) throw new Error("Nilai tidak boleh kosong.");
  if (["siteName", "tagline", "heroCaption", "footerText"].includes(key) && text.length > 160) {
    throw new Error("Teks maksimal 160 karakter.");
  }
  if (key === "danaNumber" && !/^[0-9 +().-]{8,24}$/.test(text)) {
    throw new Error("Nomor DANA tidak valid. Masukkan angka dan pemisah saja.");
  }
  if (["whatsappUrl", "telegramUrl", "qrisImageUrl", "channelUrl"].includes(key) && !validHttpsUrl(text)) {
    throw new Error("URL harus menggunakan HTTPS yang valid.");
  }
  if (key === "videoUrl" && !(validHttpsUrl(text) || /^[a-zA-Z0-9_./-]{1,240}$/.test(text) && !text.includes(".."))) {
    throw new Error("Video harus berupa URL HTTPS atau path relatif aman, misalnya video.mp4.");
  }
  if (text.length > 1200) throw new Error("Nilai terlalu panjang.");
  const config = await getWebsiteConfig();
  config[key] = text;
  await updateSettings({ website_config: config });
  return key;
}

async function resetWebsiteConfig() {
  await updateSettings({ website_config: { ...DEFAULT_WEBSITE_CONFIG } });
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
    [{ text: "🎤 Lyrics Studio", callback_data: "menu:lyrics" }],
    [{ text: "📊 System Monitor", callback_data: "menu:monitor" }]
  ]
};

async function menuText(section) {
  if (section === "lyrics") {
    return {
      text: [
        "🎤 DARKSOUL LYRICS STUDIO",
        "Buat video lirik lewat langkah singkat, tanpa mengetik perintah panjang.",
        "",
        "1. Pilih judul + artis atau tempel URL YouTube/Spotify.",
        "2. Masukkan rentang waktu maksimal 60 detik.",
        "3. Konfirmasi bahwa kamu punya hak/izin atas materi tersebut.",
        "",
        "Hasil video dikirim langsung ke chat Telegram ini."
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: "🎵 Cari dari judul + artis", callback_data: "lyrics:start:title" }],
        [{ text: "🔗 Gunakan URL YouTube / Spotify", callback_data: "lyrics:start:url" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "ai") {
    const s = await getSettings();
    return {
      text: [
        "🤖 AI CONTROL",
        "Status: " + (s.ai_enabled ? "🟢 AKTIF" : "🔴 NONAKTIF"),
        "Mode: " + s.ai_mode,
        "Model: " + (s.gemini_model || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"),
        "Personalisasi tambahan: " + (s.ai_persona ? s.ai_persona.slice(0, 180) : "Kosong · karakter asli tetap aktif"),
        "",
        "Perintah cepat: /ai_on, /ai_off, /aistatus",
        "Ubah gaya tambahan: /persona isi instruksi · lihat: /persona lihat · reset: /persona reset",
        "Model: /model gemini-3.5-flash-lite"
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: s.ai_enabled ? "⏸ Nonaktifkan AI" : "▶️ Aktifkan AI", callback_data: "ai:toggle" }],
        [{ text: "Santai", callback_data: "ai:mode:santai" }, { text: "Formal", callback_data: "ai:mode:formal" }],
        [{ text: "Guru", callback_data: "ai:mode:guru" }, { text: "Cuek", callback_data: "ai:mode:cuek" }],
        [{ text: "Roasting", callback_data: "ai:mode:roasting" }, { text: "Imut", callback_data: "ai:mode:imut" }],
        [{ text: "Galak (bercanda)", callback_data: "ai:mode:marah" }],
        [{ text: "♻️ Reset persona", callback_data: "ai:persona:reset" }],
        [{ text: "⬅️ Menu utama", callback_data: "menu:home" }]
      ]}
    };
  }
  if (section === "web") {
    const s = await getSettings();
    const n = await getWebsiteConfig();
    const notices = await supabaseRequest("site_announcements?select=message,active&id=eq.1&limit=1");
    const notice = notices?.[0];
    return {
      text: [
        "🌐 WEBSITE CONTROL",
        "Website: fattsxion.my.id",
        "Status: " + (s.maintenance_mode ? "🟠 MAINTENANCE" : "🟢 ONLINE"),
        "Nama: " + n.siteName,
        "Tagline: " + n.tagline,
        "WhatsApp: " + n.whatsappUrl,
        "Telegram: " + n.telegramUrl,
        "DANA: " + n.danaNumber,
        "QRIS: " + n.qrisImageUrl,
        "Video: " + n.videoUrl,
        "Pengumuman: " + (notice?.active ? String(notice.message).slice(0, 180) : "Tidak ada"),
        "",
        "Ubah dari Telegram:",
        "/setsite title Nama Website",
        "/setsite tagline Teks tagline",
        "/setsite caption Teks caption video",
        "/setsite whatsapp https://wa.me/...",
        "/setsite telegram https://t.me/...",
        "/setsite dana 08xxxxxxxxxx",
        "/setsite qris https://.../qris.png",
        "/setsite video video.mp4 atau URL HTTPS",
        "/setsite channel https://whatsapp.com/channel/...",
        "/setsite footer Teks footer",
        "/site_reset untuk mengembalikan pengaturan awal.",
        "/notice isi pengumuman · /clear_notice"
      ].join("\n"),
      keyboard: { inline_keyboard: [
        [{ text: s.maintenance_mode ? "🟢 Matikan maintenance" : "🟠 Aktifkan maintenance", callback_data: "web:maintenance" }],
        [{ text: "🗑 Hapus pengumuman", callback_data: "web:clear" }],
        [{ text: "🔄 Muat ulang", callback_data: "menu:web" }],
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

async function getLyricsSession(chatId) {
  const settings = await getSettings();
  const config = settings.website_config || {};
  return config.lyricsSessions?.[String(chatId)] || null;
}

async function setLyricsSession(chatId, session) {
  const settings = await getSettings();
  const config = { ...(settings.website_config || {}) };
  const sessions = { ...(config.lyricsSessions || {}) };
  if (session) sessions[String(chatId)] = { ...session, updatedAt: Date.now() };
  else delete sessions[String(chatId)];
  config.lyricsSessions = sessions;
  await updateSettings({ website_config: config });
}

async function startLyrics(token, chatId, mode) {
  await setLyricsSession(chatId, { mode, step: mode === "title" ? "title_artist" : "url" });
  if (mode === "title") {
    await telegramSend(token, chatId,
      "🎵 Kirim judul lagu dan nama artis dalam satu pesan.\nContoh: Blinding Lights | The Weeknd\n\nKirim /batal untuk membatalkan."
    );
  } else {
    await telegramSend(token, chatId,
      "🔗 Tempel URL video YouTube atau Spotify.\n\nKirim /batal untuk membatalkan."
    );
  }
}

async function askLyricsPart(token, chatId, session) {
  session.step = "part";
  await setLyricsSession(chatId, session);
  await telegramSend(token, chatId,
    "⏱️ Masukkan rentang waktu video.\nContoh: 00:10 - 00:35\nDurasi maksimal 60 detik.\n\nKirim /batal untuk membatalkan."
  );
}

async function runLyrics(token, chatId, session) {
  await setLyricsSession(chatId, null);
  await telegramSend(token, chatId, "⏳ Sedang meminta API membuat video lirik. Proses bisa memerlukan waktu...");
  try {
    const params = new URLSearchParams({ key: "lyricsdev", part: session.part });
    if (session.mode === "url") params.set("url", session.url);
    else {
      params.set("title", session.title);
      params.set("artist", session.artist);
    }
    const response = await fetch("https://rizkyrohan.ai.id/api/lyricsdev?" + params.toString(), {
      method: "GET", signal: AbortSignal.timeout(180000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.status || !data.result?.videoUrl) {
      await telegramSend(token, chatId,
        "❌ Gagal membuat video: " + String(data.message || "API tidak mengembalikan video.").slice(0, 500) +
        "\nPeriksa judul/artis atau URL, lalu coba lagi."
      );
      return;
    }
    const result = data.result;
    await telegramCall(token, "sendVideo", {
      chat_id: chatId,
      video: result.videoUrl,
      caption: "🎤 LYRICS VIDEO\n\nTitle: " + String(result.titleSong || session.title || "Dari URL").slice(0, 180) +
        "\nArtist: " + String(result.artistsSong || session.artist || "-").slice(0, 120) +
        "\nPart: " + String(result.duration || session.part).slice(0, 40)
    });
  } catch (error) {
    await telegramSend(token, chatId,
      "❌ Proses gagal: " + String(error.message || "Kesalahan API").slice(0, 400) +
      "\nJika muncul timeout dari layanan API, masalahnya ada di server penyedia API."
    );
  }
}

async function handleLyricsText(token, chatId, text) {
  const session = await getLyricsSession(chatId);
  if (!session) return false;
  const value = String(text || "").trim();
  if (session.step === "title_artist") {
    const parts = value.split("|").map(x => x.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0].length > 120 || parts[1].length > 120) {
      await telegramSend(token, chatId, "Format belum tepat. Kirim seperti ini:\nBlinding Lights | The Weeknd");
      return true;
    }
    session.title = parts[0];
    session.artist = parts[1];
    await askLyricsPart(token, chatId, session);
    return true;
  }
  if (session.step === "url") {
    try {
      const parsed = new URL(value);
      if (!["youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com", "open.spotify.com"].includes(parsed.hostname.toLowerCase())) throw new Error();
    } catch {
      await telegramSend(token, chatId, "URL tidak valid. Tempel tautan YouTube atau Spotify yang lengkap.");
      return true;
    }
    session.url = value;
    await askLyricsPart(token, chatId, session);
    return true;
  }
  if (session.step === "part") {
    const match = value.match(/^(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})$/);
    if (!match) {
      await telegramSend(token, chatId, "Format waktu belum tepat. Contoh: 00:10 - 00:35");
      return true;
    }
    const [, sh, sm, eh, em] = match;
    const start = Number(sh) * 60 + Number(sm);
    const end = Number(eh) * 60 + Number(em);
    if (Number(sm) >= 60 || Number(em) >= 60 || end <= start || end - start > 60) {
      await telegramSend(token, chatId, "Rentang waktu tidak valid. Durasi maksimal 60 detik.");
      return true;
    }
    session.part = value;
    session.step = "confirm";
    await setLyricsSession(chatId, session);
    await telegramSend(token, chatId,
      "🔐 KONFIRMASI PENGGUNAAN\n\nPastikan kamu memiliki hak atau izin untuk menggunakan audio dan lirik ini. Konfirmasi hanya jika benar.",
      { inline_keyboard: [
        [{ text: "✅ Saya punya hak/izin, lanjutkan", callback_data: "lyrics:confirm" }],
        [{ text: "✖️ Batalkan", callback_data: "lyrics:cancel" }]
      ]}
    );
    return true;
  }
  return true;
}

async function handleCallback(token, callback) {
  const chatId = String(callback.message?.chat?.id || "");
  const adminChatId = String(process.env.TELEGRAM_ADMIN_CHAT_ID || "");
  if (chatId !== adminChatId || String(callback.from?.id || "") !== adminChatId) return;
  const data = String(callback.data || "");
  const messageId = callback.message?.message_id;
  try {
    if (data.startsWith("approval:")) {
      const parts = data.split(":");
      const decision = parts[1];
      const approvalId = parts[2] || "";
      if (!["yes", "no"].includes(decision) || !/^[0-9a-f-]{36}$/i.test(approvalId)) {
        throw new Error("Permintaan persetujuan tidak valid.");
      }
      const nextStatus = decision === "yes" ? "approved" : "rejected";
      const rows = await supabaseRequest(
        "darksoul_action_approvals?id=eq." + encodeURIComponent(approvalId) +
        "&status=eq.pending&expires_at=gt." + encodeURIComponent(new Date().toISOString()),
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ status: nextStatus, decided_at: new Date().toISOString() })
        }
      );
      if (!Array.isArray(rows) || rows.length !== 1) {
        await telegramEdit(token, chatId, messageId,
          "⌛ Permintaan sudah diproses, ditolak, atau kedaluwarsa. Tidak ada perubahan yang dijalankan.",
          { inline_keyboard: [] });
        await telegramCall(token, "answerCallbackQuery", {
          callback_query_id: callback.id, text: "Permintaan tidak lagi aktif.", show_alert: true
        });
        return;
      }
      await telegramEdit(token, chatId, messageId,
        (decision === "yes" ? "✅ DISETUJUI" : "❌ DITOLAK") +
        "\\n\\nID: " + approvalId +
        "\\nJenis: " + String(rows[0].action_type || "aksi").toUpperCase() +
        "\\nStatus: " + nextStatus.toUpperCase() +
        (decision === "yes"
          ? "\\n\\nPersetujuan tercatat. Aplikasi dapat melanjutkan eksekusi melalui endpoint status persetujuan."
          : "\\n\\nTidak ada eksekusi yang dilakukan."),
        { inline_keyboard: [] });
      await telegramCall(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: decision === "yes" ? "Persetujuan tersimpan." : "Permintaan ditolak."
      });
      return;
    } else if (data.startsWith("menu:")) {
      await showMenu(token, chatId, messageId, data.slice(5));
    } else if (data === "lyrics:start:title" || data === "lyrics:start:url") {
      await startLyrics(token, chatId, data.endsWith(":title") ? "title" : "url");
      await telegramCall(token, "answerCallbackQuery", { callback_query_id: callback.id });
      return;
    } else if (data === "lyrics:confirm") {
      const session = await getLyricsSession(chatId);
      if (!session || session.step !== "confirm") throw new Error("Sesi Lyrics Studio tidak ditemukan. Mulai ulang dari menu.");
      await telegramCall(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Konfirmasi diterima." });
      await runLyrics(token, chatId, session);
      return;
    } else if (data === "lyrics:cancel") {
      await setLyricsSession(chatId, null);
      await telegramSend(token, chatId, "✖️ Pembuatan video lirik dibatalkan.");
      await telegramCall(token, "answerCallbackQuery", { callback_query_id: callback.id });
      return;
    } else if (data === "ai:toggle") {
      const s = await getSettings();
      await updateSettings({ ai_enabled: !s.ai_enabled });
      await showMenu(token, chatId, messageId, "ai");
    } else if (data.startsWith("ai:mode:")) {
      const mode = data.split(":")[2];
      if (["santai", "formal", "guru", "cuek", "roasting", "imut", "marah"].includes(mode)) await updateSettings({ ai_mode: mode });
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
    console.error("Telegram callback error:", error.message);
    await telegramCall(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: String(error.message || "Aksi gagal").slice(0, 180),
      show_alert: true
    }).catch(() => {});
  }
}

module.exports = async (req, res) => {
  if (String(req.query?.approval || "") === "1") return actionApprovalHandler(req, res);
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
      if (String(update.callback_query.message?.chat?.id || "") === adminChatId &&
          String(update.callback_query.from?.id || "") === adminChatId) {
        await handleCallback(token, update.callback_query);
      }
      return send(res, 200, { ok: true });
    }

    const message = update.message;
    if (!message?.text || !message?.chat?.id) return send(res, 200, { ok: true });
    const chatId = String(message.chat.id);
    if (chatId !== adminChatId || String(message.from?.id || "") !== adminChatId) return send(res, 200, { ok: true });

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

    if (commandToken === "/lyrics" || commandToken === "/lyricsdev") {
      await showMenu(token, chatId, null, "lyrics");
      return send(res, 200, { ok: true });
    }
    if (commandToken === "/batal" || commandToken === "/cancel") {
      await setLyricsSession(chatId, null);
      await telegramSend(token, chatId, "✖️ Sesi Lyrics Studio dibatalkan.");
      return send(res, 200, { ok: true });
    }
    if (await handleLyricsText(token, chatId, message.text)) {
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

    if (commandToken === "/site" || commandToken === "/website") {
      await showMenu(token, chatId, null, "web");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/setsite") {
      const split = args.match(/^([a-z_]+)\s+([\s\S]+)$/i);
      if (!split) {
        await telegramSend(token, chatId, "Format: /setsite field nilai\nContoh: /setsite title FattsXion AI\nKirim /site untuk melihat semua field.");
      } else {
        try {
          const key = await updateWebsiteField(split[1].toLowerCase(), split[2]);
          await telegramSend(token, chatId, "✅ Website diperbarui: " + key + "\nPerubahan akan tampil setelah halaman dimuat ulang.");
        } catch (error) {
          await telegramSend(token, chatId, "❌ " + String(error.message || "Gagal memperbarui website").slice(0, 700));
        }
      }
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/site_reset") {
      await resetWebsiteConfig();
      await telegramSend(token, chatId, "♻️ Pengaturan website dikembalikan ke konfigurasi awal.");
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

    if (commandToken === "/ai" || commandToken === "/aistatus") {
      await showMenu(token, chatId, null, "ai");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/ai_on" || commandToken === "/ai_off") {
      const enabled = commandToken === "/ai_on";
      await updateSettings({ ai_enabled: enabled });
      await telegramSend(token, chatId, enabled
        ? "🟢 DarkSoul AI sekarang AKTIF."
        : "🔴 DarkSoul AI sekarang NONAKTIF.");
      return send(res, 200, { ok: true });
    }

    if (commandToken === "/persona") {
      if (!args) {
        await telegramSend(token, chatId, "Format: /persona tulis gaya/instruksi tambahan\n/persona lihat untuk melihat tambahan aktif\n/persona reset untuk menghapus tambahan. Karakter asli DarkSoul tetap tersimpan.");
      } else if (args.toLowerCase() === "lihat") {
        const settings = await getSettings();
        await telegramSend(token, chatId, "🧩 PERSONALISASI TAMBAHAN\n" + (settings.ai_persona || "Belum ada tambahan. Karakter asli DarkSoul tetap aktif."));
      } else if (args.toLowerCase() === "reset") {
        await updateSettings({ ai_persona: "" });
        await telegramSend(token, chatId, "♻️ Personalisasi tambahan direset. Karakter asli DarkSoul tetap aktif.");
      } else {
        await updateSettings({ ai_persona: args.slice(0, 500) });
        await telegramSend(token, chatId, "✅ Personalisasi tambahan disimpan. Karakter asli DarkSoul tidak ditimpa.");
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
