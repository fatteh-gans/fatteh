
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
    return res.status(500).json({ error: "Supabase configuration missing" });
  }

  async function rpc(name, args = {}) {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": key,
        "Authorization": `Bearer ${key}`
      },
      body: JSON.stringify(args)
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error("Supabase request failed");
    }

    return data;
  }

  try {
    if (req.method === "GET") {
      const stats = await rpc("get_site_stats");
      return res.status(200).json(stats);
    }

    if (req.method === "POST") {
      const { action, visitor_id } = req.body || {};

      if (action === "visit") {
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

      return res.status(400).json({ error: "Invalid action" });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    return res.status(500).json({ error: "Statistics request failed" });
  }
};
