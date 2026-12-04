const crypto = require("crypto");

const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app"
];

function send(res, status, data) {
  return res.status(status).json(data);
}

function b64url(value) {
  return Buffer.from(value).toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Konfigurasi Supabase belum lengkap di Vercel.");
  return { url: url.replace(/\/+$/, ""), key };
}

async function getAuthenticatedUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;

  const { url, key } = getSupabaseConfig();
  const response = await fetch(url + "/auth/v1/user", {
    headers: { apikey: key, Authorization: "Bearer " + token }
  });
  const user = await response.json().catch(() => ({}));
  if (!response.ok || !user.id) {
    const error = new Error("Sesi login tidak valid. Silakan login kembali.");
    error.status = 401;
    throw error;
  }
  return user;
}

function isOwner(user) {
  const ownerEmail = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
  return Boolean(user && ownerEmail && user.email &&
    user.email.toLowerCase() === ownerEmail && user.email_confirmed_at);
}

function getAppJwt() {
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = (process.env.GITHUB_APP_PRIVATE_KEY || "").replace(/\\n/g, "\n");
  if (!appId || !privateKey) {
    const error = new Error("GitHub App belum dikonfigurasi. Isi GITHUB_APP_ID dan GITHUB_APP_PRIVATE_KEY di Vercel.");
    error.status = 503;
    throw error;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 8 * 60, iss: appId }));
  const unsigned = header + "." + payload;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  return unsigned + "." + signer.sign(privateKey, "base64url");
}

async function getInstallationToken() {
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID;
  if (!installationId || !/^\d+$/.test(installationId)) {
    const error = new Error("GITHUB_APP_INSTALLATION_ID belum dipasang dengan benar di Vercel.");
    error.status = 503;
    throw error;
  }

  const jwt = getAppJwt();
  const response = await fetch(
    "https://api.github.com/app/installations/" + installationId + "/access_tokens",
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + jwt,
        "X-GitHub-Api-Version": "2022-11-28"
      }
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.token) {
    console.error("GitHub installation token error:", response.status, data.message);
    const error = new Error("GitHub App gagal memperoleh token instalasi. Periksa App ID, private key, dan Installation ID.");
    error.status = 502;
    throw error;
  }
  return data.token;
}

async function githubRequest(path, token) {
  const response = await fetch("https://api.github.com" + path, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || "Permintaan ke GitHub gagal.");
    error.status = response.status === 404 ? 404 : 502;
    throw error;
  }
  return data;
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return send(res, 401, { error: "Silakan login terlebih dahulu." });
    if (!isOwner(user)) return send(res, 403, { error: "Akses GitHub hanya tersedia untuk Owner FattsXion." });

    let body = req.body || {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); }
      catch { return send(res, 400, { error: "Format JSON tidak valid." }); }
    }

    const action = body.action;
    if (!["repositories", "read_file"].includes(action)) {
      return send(res, 400, { error: "Aksi GitHub tidak dikenal." });
    }

    const token = await getInstallationToken();

    if (action === "repositories") {
      const repos = await githubRequest("/installation/repositories?per_page=100", token);
      return send(res, 200, {
        repositories: (repos.repositories || []).map(repo => ({
          full_name: repo.full_name,
          name: repo.name,
          private: repo.private,
          default_branch: repo.default_branch,
          description: repo.description,
          html_url: repo.html_url
        })),
        total_count: repos.total_count || 0
      });
    }

    const repository = String(body.repository || "");
    const filePath = String(body.path || "").replace(/^\/+/, "");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
        !filePath || filePath.length > 500 ||
        filePath.split("/").some(part => !part || part === "." || part === "..")) {
      return send(res, 400, { error: "Nama repository atau path file tidak valid." });
    }

    const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
    const file = await githubRequest(
      "/repos/" + repository + "/contents/" + encodedPath,
      token
    );
    if (Array.isArray(file) || file.type !== "file" || !file.content) {
      return send(res, 400, { error: "Path tersebut bukan satu file. Kirim path file lengkap." });
    }
    if (file.size > 500000) {
      return send(res, 413, { error: "File terlalu besar untuk dibaca lewat AI (maksimal 500 KB)." });
    }

    const content = Buffer.from(file.content.replace(/\n/g, ""), "base64").toString("utf8");
    return send(res, 200, {
      repository,
      path: file.path,
      name: file.name,
      size: file.size,
      content
    });
  } catch (error) {
    console.error("FattsXion GitHub API error:", error.message);
    return send(res, error.status || 500, {
      error: error.message || "Terjadi kesalahan saat mengakses GitHub."
    });
  }
};
