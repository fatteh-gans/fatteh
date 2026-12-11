const ALLOWED_ORIGINS = new Set([
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
]);

const DEFAULT_CONFIG = {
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

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed." });

  const url = String(process.env.SUPABASE_URL || "").replace(/\\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) return res.status(503).json({ error: "Website config belum dikonfigurasi." });

  try {
    const response = await fetch(
      url + "/rest/v1/bot_control_settings?select=website_config,updated_at&id=eq.1&limit=1",
      { headers: { apikey: key, Authorization: "Bearer " + key } }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.message || "Supabase request failed.");
    const stored = data?.[0]?.website_config || {};
    const config = { ...DEFAULT_CONFIG };
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (typeof stored[key] === "string" && stored[key].length <= 1200) config[key] = stored[key];
    }
    return res.status(200).json({ config, updatedAt: data?.[0]?.updated_at || null });
  } catch (error) {
    console.error("Site config API:", error.message);
    return res.status(503).json({ error: "Website config gagal dimuat." });
  }
};
