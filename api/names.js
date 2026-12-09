const crypto = require("crypto");
const net = require("net");

const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
];

function getClientIp(req) {
  const realIp = String(req.headers["x-real-ip"] || "").trim();
  if (realIp && net.isIP(realIp)) return realIp;
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  for (let i = forwarded.length - 1; i >= 0; i--) {
    if (net.isIP(forwarded[i])) return forwarded[i];
  }
  return null;
}

module.exports = async (req, res) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({ error: "Method tidak diizinkan." });
  }

  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    return res.status(500).json({ error: "Konfigurasi database belum lengkap." });
  }

  async function supabase(path, options = {}) {
    const response = await fetch(url + path, {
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
      console.error("Visitor names database error:", response.status, data);
      throw new Error("Database nama pengguna belum siap.");
    }
    return data;
  }

  try {
    const ip = getClientIp(req);
    if (!ip) return res.status(503).json({ error: "Permintaan tidak dapat diverifikasi." });
    const ipHash = crypto.createHmac("sha256", key)
      .update("fattsxion-names-rate-limit:v1:" + ip)
      .digest("hex");
    const rateResponse = await fetch(url + "/rest/v1/rpc/consume_guest_rate_limit", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ p_ip_hash: ipHash })
    });
    const rate = await rateResponse.json().catch(() => null);
    if (!rateResponse.ok) throw new Error("Rate limit tidak dapat diperiksa.");
    if (!rate?.allowed) {
      res.setHeader("Retry-After", String(rate.retry_after_seconds || 60));
      return res.status(429).json({ error: "Terlalu banyak permintaan. Coba lagi sebentar." });
    }

    if (req.method === "GET") {
      const params = new URLSearchParams({
        select: "nickname,created_at",
        order: "created_at.desc",
        limit: "200"
      });
      const names = await supabase("/rest/v1/site_user_names?" + params);
      return res.status(200).json({ names: Array.isArray(names) ? names : [] });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const visitorId = body.visitor_id;
    const nickname = typeof body.nickname === "string"
      ? body.nickname.normalize("NFKC").trim().replace(/\s+/g, " ")
      : "";

    if (typeof visitorId !== "string" ||
        visitorId.length < 5 || visitorId.length > 100 ||
        !/^[a-zA-Z0-9_-]+$/.test(visitorId)) {
      return res.status(400).json({ error: "Identitas pengunjung tidak valid." });
    }

    const chars = Array.from(nickname);
    if (chars.length < 2 || chars.length > 24 ||
        !/^[\p{L}\p{M}\p{N} ._-]+$/u.test(nickname) ||
        !/[\p{L}\p{N}]/u.test(nickname)) {
      return res.status(400).json({
        error: "Gunakan nama panggilan 2-24 karakter. Hindari simbol atau informasi pribadi."
      });
    }

    const saved = await supabase(
      "/rest/v1/site_user_names?on_conflict=visitor_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          visitor_id: visitorId,
          nickname,
          updated_at: new Date().toISOString()
        })
      }
    );
    return res.status(200).json({
      success: true,
      nickname: saved?.[0]?.nickname || nickname
    });
  } catch (error) {
    console.error("Visitor names API:", error);
    return res.status(500).json({ error: error.message || "Terjadi kesalahan server." });
  }
};
