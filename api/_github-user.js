const crypto = require("crypto");

function config() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Konfigurasi Supabase server belum lengkap.");
  return { url: url.replace(/\/+$/, ""), key };
}

function encryptionKey() {
  const raw = process.env.GITHUB_TOKEN_ENCRYPTION_KEY || "";
  let key;
  if (/^[a-f0-9]{64}$/i.test(raw)) key = Buffer.from(raw, "hex");
  else {
    try { key = Buffer.from(raw, "base64"); } catch { key = Buffer.alloc(0); }
  }
  if (key.length !== 32) throw new Error("Kunci enkripsi GitHub belum dikonfigurasi.");
  return key;
}

function decryptToken(value) {
  const parts = String(value || "").split(".");
  if (parts.length !== 3) throw new Error("Token GitHub tersimpan tidak valid.");
  const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

async function getGithubConnection(userId) {
  if (!userId) return null;
  const { url, key } = config();
  const query = new URLSearchParams({
    select: "github_user_id,github_login,encrypted_token,scopes,connected_at",
    user_id: "eq." + userId,
    limit: "1"
  });
  const response = await fetch(url + "/rest/v1/github_connections?" + query, {
    headers: { apikey: key, Authorization: "Bearer " + key }
  });
  const rows = await response.json().catch(() => []);
  if (!response.ok) throw new Error("Tidak dapat memeriksa koneksi GitHub pengguna.");
  return rows?.[0] || null;
}

async function getGithubToken(userId) {
  const connection = await getGithubConnection(userId);
  if (!connection?.encrypted_token) return null;
  return { token: decryptToken(connection.encrypted_token), connection };
}

module.exports = { getGithubConnection, getGithubToken };
