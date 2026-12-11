const ALLOWED_ORIGINS = new Set([
  "https://fatteh-gans.github.io",
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
]);

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed." });

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return res.status(503).json({ error: "Layanan status belum dikonfigurasi." });

  async function read(path) {
    const response = await fetch(url.replace(/\/+$/, "") + "/rest/v1/" + path, {
      headers: { apikey: key, Authorization: "Bearer " + key }
    });
    if (!response.ok) throw new Error("Database unavailable");
    return response.json();
  }

  try {
    const [settings, notices] = await Promise.all([
      read("bot_control_settings?select=maintenance_mode,website_config,updated_at&id=eq.1&limit=1"),
      read("site_announcements?select=message,active,updated_at&id=eq.1&limit=1")
    ]);
    const notice = notices?.[0];
    return res.status(200).json({
      service: "DarkSoul AI Update Center",
      status: settings?.[0]?.maintenance_mode ? "maintenance" : "online",
      announcement: notice?.active ? notice.message : "",
      updatedAt: notice?.updated_at || null,
      websiteConfig: settings?.[0]?.website_config || {}
    });
  } catch {
    return res.status(503).json({ error: "Status website belum tersedia. Jalankan SQL Control Center di Supabase." });
  }
};
