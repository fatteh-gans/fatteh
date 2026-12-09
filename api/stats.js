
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
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);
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

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;

  if (!url || !key) {
    return res.status(500).json({
      error: "Konfigurasi Supabase belum lengkap"
    });
  }

  async function rpc(name, args = {}) {
    const response = await fetch(
      `${url}/rest/v1/rpc/${name}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": key,
          "Authorization": `Bearer ${key}`
        },
        body: JSON.stringify(args)
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      console.error("Supabase RPC Error:", name, data);

      throw new Error(
        data?.message ||
        data?.details ||
        `RPC ${name} gagal (${response.status})`
      );
    }

    return data;
  }

  try {
    const clientIp = getClientIp(req);
    if (!clientIp) {
      return res.status(503).json({ error: "Identitas jaringan tidak dapat diverifikasi." });
    }
    const ipHash = crypto.createHmac("sha256", key)
      .update("fattsxion-rate-limit:v1:" + clientIp)
      .digest("hex");
    const rate = await rpc("consume_guest_rate_limit", { p_ip_hash: ipHash });
    if (!rate?.allowed) {
      res.setHeader("Retry-After", String(rate?.retry_after_seconds || 60));
      return res.status(429).json({ error: "Terlalu banyak permintaan. Coba lagi sebentar." });
    }

    if (req.method === "GET") {
      const stats = await rpc("get_site_stats");
      return res.status(200).json(stats);
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body || {};

      const { action, visitor_id } = body;

      if (action === "visit") {
        if (
          typeof visitor_id !== "string" ||
          visitor_id.length < 5 ||
          visitor_id.length > 100
        ) {
          return res.status(400).json({
            error: "visitor_id tidak valid"
          });
        }

        const stats = await rpc("record_visit", {
          p_visitor_id: visitor_id
        });

        return res.status(200).json(stats);
      }

      if (action === "message") {
        await rpc("record_ai_message");
        const stats = await rpc("get_site_stats");

        return res.status(200).json(stats);
      }

      return res.status(400).json({
        error: "Action tidak valid"
      });
    }

    return res.status(405).json({
      error: "Method tidak diizinkan"
    });

  } catch (error) {
    console.error("Stats API Error:", error);

    return res.status(500).json({
      error: error.message || "Statistics request failed"
    });
  }
};
