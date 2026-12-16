const crypto = require("crypto");

const SITE_URL = "https://fattsxion.my.id";
const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io",
  "https://fatteh.vercel.app",
  "https://appassets.androidplatform.net"
];

function send(res, status, data) {
  return res.status(status).json(data);
}

function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL dan SUPABASE_SECRET_KEY wajib dipasang.");
  return { url: url.replace(/\/+$/, ""), key };
}

async function getUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const { url, key } = getSupabase();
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

function stateSecret() {
  const value = process.env.GITHUB_OAUTH_STATE_SECRET || "";
  if (value.length < 32) {
    const error = new Error("GITHUB_OAUTH_STATE_SECRET belum dipasang (minimal 32 karakter).");
    error.status = 503;
    throw error;
  }
  return value;
}

function signState(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", stateSecret()).update(encoded).digest("base64url");
  return encoded + "." + signature;
}

function verifyState(state) {
  if (typeof state !== "string" || state.length > 2000) return null;
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", stateSecret()).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { return null; }
  if (!payload.uid || !payload.nonce || !payload.iat || Date.now() - payload.iat > 10 * 60 * 1000 || payload.iat > Date.now() + 30000) return null;
  return payload;
}

function encryptionKey() {
  const raw = process.env.GITHUB_TOKEN_ENCRYPTION_KEY || "";
  let key;
  if (/^[a-f0-9]{64}$/i.test(raw)) key = Buffer.from(raw, "hex");
  else {
    try { key = Buffer.from(raw, "base64"); } catch { key = Buffer.alloc(0); }
  }
  if (key.length !== 32) {
    const error = new Error("GITHUB_TOKEN_ENCRYPTION_KEY harus berupa 32 byte dalam format base64 atau 64 karakter hex.");
    error.status = 503;
    throw error;
  }
  return key;
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("base64")).join(".");
}

async function dbRequest(path, options = {}) {
  const { url, key } = getSupabase();
  const response = await fetch(url + "/rest/v1/" + path, {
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
    console.error("GitHub OAuth database error:", response.status, data);
    throw new Error("Gagal menyimpan koneksi GitHub ke Supabase.");
  }
  return data;
}

async function exchangeCode(code) {
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    const error = new Error("GITHUB_OAUTH_CLIENT_ID dan GITHUB_OAUTH_CLIENT_SECRET belum dipasang.");
    error.status = 503;
    throw error;
  }
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: "https://fatteh.vercel.app/api/github-auth?action=callback"
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error(data.error_description || "GitHub gagal memberikan token akses.");
  return data;
}

async function githubUser(token) {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) throw new Error("Tidak dapat memverifikasi akun GitHub.");
  return data;
}

module.exports = async (req, res) => {
  let callbackReturnUrl = SITE_URL;
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(204).end();

  const action = String(req.query?.action || "");
  try {
    if (req.method === "GET" && action === "callback") {
      if (req.query?.error) {
        return res.redirect(302, SITE_URL + "/?github_error=" + encodeURIComponent(String(req.query.error).slice(0, 80)));
      }
      const state = verifyState(req.query?.state);
      if (state?.return_url && ALLOWED_ORIGINS.includes(state.return_url)) callbackReturnUrl = state.return_url;
      if (!state) return res.redirect(302, SITE_URL + "/?github_error=invalid_state");
      const validStates = await dbRequest("github_oauth_states?nonce=eq." + encodeURIComponent(state.nonce) + "&user_id=eq." + encodeURIComponent(state.uid) + "&expires_at=gt." + encodeURIComponent(new Date().toISOString()), {
        method: "DELETE", headers: { Prefer: "return=representation" }
      });
      if (!Array.isArray(validStates) || !validStates.length) return res.redirect(302, SITE_URL + "/?github_error=expired_state");
      const code = String(req.query?.code || "");
      if (!/^[A-Za-z0-9]+$/.test(code)) return res.redirect(302, SITE_URL + "/?github_error=invalid_code");
      const tokenData = await exchangeCode(code);
      const ghUser = await githubUser(tokenData.access_token);
      const scopes = String(tokenData.scope || "").split(",").filter(Boolean);
      await dbRequest("github_connections?on_conflict=user_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          user_id: state.uid,
          github_user_id: String(ghUser.id),
          github_login: ghUser.login,
          encrypted_token: encryptToken(tokenData.access_token),
          scopes,
          connected_at: new Date().toISOString()
        })
      });
      return res.redirect(302, callbackReturnUrl + "/?github_connected=1");
    }

    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
    const user = await getUser(req);
    if (!user) return send(res, 401, { error: "Login FattsXion diperlukan." });

    if (action === "start") {
      const clientId = process.env.GITHUB_OAUTH_CLIENT_ID;
      if (!clientId) return send(res, 503, { error: "GITHUB_OAUTH_CLIENT_ID belum dipasang." });
      const nonce = crypto.randomBytes(24).toString("hex");
      await dbRequest("github_oauth_states", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ user_id: user.id, nonce, expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString() })
      });
      const requestOrigin = req.headers.origin || "";
      const returnUrl = ALLOWED_ORIGINS.includes(requestOrigin) ? requestOrigin : SITE_URL;
      const state = signState({ uid: user.id, nonce, iat: Date.now(), return_url: returnUrl });
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: "https://fatteh.vercel.app/api/github-auth?action=callback",
        scope: "repo read:user",
        state
      });
      return send(res, 200, { authorization_url: "https://github.com/login/oauth/authorize?" + params.toString() });
    }

    if (action === "status") {
      const rows = await dbRequest("github_connections?select=github_login,github_user_id,scopes,connected_at&user_id=eq." + encodeURIComponent(user.id) + "&limit=1");
      return send(res, 200, { connected: Boolean(rows?.[0]), connection: rows?.[0] || null });
    }

    if (action === "disconnect") {
      await dbRequest("github_connections?user_id=eq." + encodeURIComponent(user.id), { method: "DELETE" });
      return send(res, 200, { success: true });
    }

    return send(res, 400, { error: "Aksi OAuth tidak dikenal." });
  } catch (error) {
    console.error("GitHub OAuth error:", error.message);
    if (req.method === "GET" && action === "callback") {
      return res.redirect(302, callbackReturnUrl + "/?github_error=" + encodeURIComponent("callback_failed"));
    }
    return send(res, error.status || 500, { error: error.message || "GitHub OAuth gagal." });
  }
};
