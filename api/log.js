"use strict";

const ALLOWED_ORIGINS = new Set([
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://appassets.androidplatform.net"
]);

// Lightweight per-instance throttle. The endpoint accepts metadata only, never auth headers.
const recentReports = new Map();
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 5;

function clean(value, max = 500) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/[^\s)]+/gi, "[URL]")
    .replace(/(bearer\s+)[a-z0-9._~+/-]+=*/gi, "$1[REDACTED]")
    .replace(/(api[_-]?key|token|secret|password)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[REDACTED]")
    .slice(0, max);
}

function send(res, status, data) {
  return res.status(status).json(data);
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Origin tidak diizinkan." });

  try {
    let body = req.body || {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); }
      catch { return send(res, 400, { error: "JSON tidak valid." }); }
    }

    const message = clean(body.message, 700);
    const stack = clean(body.stack, 1200);
    const source = clean(body.source, 100);
    const page = clean(body.page, 180);
    const kind = body.kind === "unhandledrejection" ? "UNHANDLED PROMISE" : "JAVASCRIPT ERROR";

    if (!message) return send(res, 400, { error: "Detail error kosong." });

    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const key = forwarded || "unknown";
    const now = Date.now();
    const bucket = recentReports.get(key);
    if (bucket && now - bucket.start < WINDOW_MS && bucket.count >= MAX_PER_WINDOW) {
      return send(res, 429, { error: "Batas laporan error tercapai." });
    }
    if (!bucket || now - bucket.start >= WINDOW_MS) {
      recentReports.set(key, { start: now, count: 1 });
    } else {
      bucket.count += 1;
    }
    if (recentReports.size > 500) {
      for (const [ip, value] of recentReports) {
        if (now - value.start >= WINDOW_MS) recentReports.delete(ip);
      }
    }

    const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
    const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
    if (!telegramToken || !adminChatId) {
      console.error("Endpoint logger: konfigurasi Telegram belum tersedia.");
      return send(res, 503, { error: "Logger belum dikonfigurasi." });
    }

    const text = [
      "🚨 FATTSXION CLIENT ERROR",
      "Jenis: " + kind,
      "Pesan: " + message,
      "Halaman: " + (page || "(tidak diketahui)"),
      "Sumber: " + (source || "(tidak diketahui)"),
      stack ? "Stack: " + stack : "",
      "Waktu: " + new Date().toISOString()
    ].filter(Boolean).join("\n").slice(0, 3900);

    const response = await fetch("https://api.telegram.org/bot" + telegramToken + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: adminChatId, text, disable_web_page_preview: true })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      console.error("Endpoint logger Telegram gagal:", response.status);
      return send(res, 502, { error: "Notifikasi Telegram gagal dikirim." });
    }

    return send(res, 200, { success: true });
  } catch (error) {
    console.error("Endpoint logger gagal:", error.message);
    return send(res, 500, { error: "Gagal memproses laporan error." });
  }
};
