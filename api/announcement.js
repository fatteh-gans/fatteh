function send(res, status, data) {
  return res.status(status).json(data);
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  const allowed = [
    "https://fattsxion.my.id",
    "https://www.fattsxion.my.id",
    "https://fatteh-gans.github.io",
    "https://fatteh.vercel.app",
    "https://appassets.androidplatform.net"
  ];
  if (allowed.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });

  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) return send(res, 503, { error: "Konfigurasi Supabase belum lengkap." });

  try {
    const response = await fetch(
      url + "/rest/v1/site_announcements?select=message,active,updated_at&id=eq.1&limit=1",
      { headers: { apikey: key, Authorization: "Bearer " + key } }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.message || "Supabase request failed.");
    const item = Array.isArray(data) ? data[0] : null;
    return send(res, 200, {
      message: item?.message || "",
      active: Boolean(item?.active && item?.message),
      updated_at: item?.updated_at || null
    });
  } catch (error) {
    console.error("Announcement API:", error.message);
    return send(res, 500, { error: "Pemberitahuan gagal dimuat." });
  }
};
