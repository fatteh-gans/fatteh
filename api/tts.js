const TTS_URL = "https://8001-agrf22vwgfxrajo6xtc5e3lkfy.instabox.tech/tts";
const MAX_TEXT_LENGTH = 3500;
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
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) return res.status(400).json({ error: "Teks tidak boleh kosong." });
  if (text.length > MAX_TEXT_LENGTH) {
    return res.status(413).json({ error: "Teks terlalu panjang." });
  }

  try {
    const upstream = await fetch(TTS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(30000)
    });
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => "");
      console.error("[TTS upstream]", upstream.status, detail.slice(0, 300));
      return res.status(502).json({ error: "Server suara Syaaa sedang tidak tersedia." });
    }

    const audio = Buffer.from(await upstream.arrayBuffer());
    if (!audio.length) return res.status(502).json({ error: "Server TTS mengirim audio kosong." });
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(audio.length));
    res.setHeader("Content-Disposition", 'inline; filename="syaaa.mp3"');
    return res.status(200).send(audio);
  } catch (error) {
    console.error("[DarkSoul TTS]", error);
    return res.status(502).json({ error: "Tidak dapat menghubungi server suara Syaaa." });
  }
};
