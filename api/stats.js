
const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app"
];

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
