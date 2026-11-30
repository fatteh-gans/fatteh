let nextKeyIndex = 0;

const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app"
];

function getApiKeys() {
  const keys = [];

  for (let i = 1; i <= 5; i++) {
    const key = process.env[`GEMINI_API_KEY_${i}`];
    if (key && !keys.includes(key.trim())) {
      keys.push(key.trim());
    }
  }

  if (process.env.GEMINI_API_KEYS) {
    process.env.GEMINI_API_KEYS
      .split(",")
      .map(key => key.trim())
      .filter(Boolean)
      .forEach(key => {
        if (!keys.includes(key)) keys.push(key);
      });
  }

  if (process.env.GEMINI_API_KEY) {
    const key = process.env.GEMINI_API_KEY.trim();
    if (key && !keys.includes(key)) keys.push(key);
  }

  return keys;
}

async function supabaseRPC(name, args = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;

  if (!url || !key) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }

  const response = await fetch(
    `${url}/rest/v1/rpc/${name}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: key,
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(args)
    }
  );

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error("Gagal mengakses database kuota.");
  }

  return data;
}

async function askGemini(messages, keys) {
  const contents = messages.slice(-12).map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{
      text: String(message.text || "").slice(0, 3000)
    }]
  }));

  let lastError = "Semua API sedang tidak tersedia.";

  const startIndex = nextKeyIndex % keys.length;

  for (let attempt = 0; attempt < keys.length; attempt++) {
    const index = (startIndex + attempt) % keys.length;
    const apiKey = keys[index];

    try {
      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{
                text: "Kamu adalah FattsXion AI. Jawab ramah, jelas, akurat, dan gunakan bahasa pengguna."
              }]
            },
            contents,
            generationConfig: {
              maxOutputTokens: 500
            }
          })
        }
      );

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        lastError = data?.error?.message || "Gemini API gagal.";

        const canTryNext = [
          403, 429, 500, 502, 503, 504
        ].includes(response.status);

        if (canTryNext) continue;

        const error = new Error(lastError);
        error.status = response.status;
        throw error;
      }

      const reply = data?.candidates?.[0]?.content?.parts
        ?.map(part => part.text || "")
        .join("")
        .trim();

      if (!reply) {
        lastError = "Jawaban AI kosong.";
        continue;
      }

      nextKeyIndex = (index + 1) % keys.length;

      return reply;

    } catch (error) {
      if (error.status) throw error;
      lastError = error.message || lastError;
    }
  }

  const error = new Error(lastError);
  error.status = 503;
  throw error;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || "";

  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }

  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const userId = String(req.body?.user_id || "");
  const action = req.body?.action || "chat";

  if (userId.length < 10 || userId.length > 100) {
    return res.status(400).json({
      error: "ID pengguna tidak valid."
    });
  }

  try {
    if (action === "status") {
      const quota = await supabaseRPC("get_chat_quota", {
        p_user_id: userId
      });

      return res.status(200).json({ quota });
    }

    if (action !== "chat") {
      return res.status(400).json({
        error: "Aksi tidak valid."
      });
    }

    const messages = req.body?.messages;

    if (!Array.isArray(messages) || !messages.length) {
      return res.status(400).json({
        error: "Pesan kosong."
      });
    }

    const keys = getApiKeys();

    if (!keys.length) {
      return res.status(500).json({
        error: "API Gemini belum dipasang."
      });
    }

    const quota = await supabaseRPC("consume_chat_quota", {
      p_user_id: userId
    });

    if (!quota?.allowed) {
      return res.status(429).json({
        error: "Kuota chat kamu sudah habis. Tunggu sampai reset 3 jam berikutnya.",
        quota
      });
    }

    try {
      const reply = await askGemini(messages, keys);

      return res.status(200).json({
        reply,
        quota
      });

    } catch (error) {
      await supabaseRPC("release_chat_quota", {
        p_user_id: userId
      }).catch(() => null);

      return res.status(error.status || 503).json({
        error: error.message || "AI sedang tidak tersedia."
      });
    }

  } catch (error) {
    console.error("Chat API error:", error);

    return res.status(500).json({
      error: error.message || "Terjadi kesalahan server."
    });
  }
}
