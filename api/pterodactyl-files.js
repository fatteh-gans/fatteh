const ALLOWED_ORIGINS = [
  "https://fattsxion.my.id",
  "https://www.fattsxion.my.id",
  "https://fatteh-gans.github.io"
];

function reply(res, status, data) {
  return res.status(status).json(data);
}

function safePath(value, allowRoot = true) {
  const input = String(value ?? "").trim();
  if (!input && allowRoot) return "/";
  if (!input || input.length > 500 || input.includes("\\") || input.includes("\0")) {
    throw new Error("Path file tidak valid.");
  }
  const parts = input.split("/").filter(Boolean);
  if (parts.some(part => part === "." || part === "..")) {
    throw new Error("Path relatif tidak diizinkan.");
  }
  return "/" + parts.join("/");
}

function getConfig() {
  const panel = (process.env.PTERODACTYL_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.PTERODACTYL_CLIENT_API_KEY || "").trim();
  const server = (process.env.PTERODACTYL_SERVER_ID || "").trim();
  if (!panel || !key || !server) {
    throw new Error("Konfigurasi Pterodactyl belum lengkap di Vercel.");
  }
  const parsed = new URL(panel);
  if (parsed.protocol !== "https:") {
    throw new Error("PTERODACTYL_URL harus menggunakan HTTPS.");
  }
  return { panel, key, server };
}

async function verifyOwner(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;

  const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const publishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "").trim();
  const ownerEmail = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!supabaseUrl || !publishableKey || !ownerEmail) {
    throw new Error("Konfigurasi autentikasi owner belum lengkap.");
  }

  const response = await fetch(supabaseUrl + "/auth/v1/user", {
    headers: {
      apikey: publishableKey,
      Authorization: "Bearer " + token
    }
  });
  const user = await response.json().catch(() => ({}));
  if (!response.ok || !user.id) return null;
  if (!user.email || user.email.toLowerCase() !== ownerEmail || !user.email_confirmed_at) {
    return { forbidden: true };
  }
  return user;
}

async function pteroRequest(config, endpoint, options = {}) {
  const response = await fetch(config.panel + "/api/client/servers/" +
    encodeURIComponent(config.server) + endpoint, {
      method: options.method || "GET",
      headers: {
        Authorization: "Bearer " + config.key,
        Accept: "application/vnd.pterodactyl.v1+json",
        ...(options.contentType ? { "Content-Type": options.contentType } : {})
      },
      ...(options.body !== undefined ? { body: options.body } : {})
    });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("Pterodactyl API HTTP " + response.status +
      (detail ? ": " + detail.slice(0, 300) : ""));
  }
  if (options.raw) return response.text();
  if (response.status === 204) return null;
  return response.json().catch(() => ({}));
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
  if (req.method !== "POST") return reply(res, 405, { error: "Method tidak diizinkan." });

  try {
    const owner = await verifyOwner(req);
    if (!owner) return reply(res, 401, { error: "Login FattsXion diperlukan." });
    if (owner.forbidden) return reply(res, 403, { error: "Fitur ini hanya untuk owner FattsXion." });

    const config = getConfig();
    let body = req.body || {};
    if (typeof body === "string") body = JSON.parse(body);
    const action = String(body.action || "");
    const path = safePath(body.path || "/");

    if (action === "list") {
      const data = await pteroRequest(config, "/files/list?directory=" + encodeURIComponent(path));
      return reply(res, 200, {
        directory: path,
        files: (data.data || data.attributes?.data || []).map(item => ({
          name: item.attributes?.name || item.name,
          isFile: item.attributes?.is_file ?? item.is_file,
          size: item.attributes?.size ?? item.size ?? 0,
          modifiedAt: item.attributes?.modified_at ?? item.modified_at ?? null
        }))
      });
    }

    if (action === "read") {
      const content = await pteroRequest(config, "/files/contents?file=" + encodeURIComponent(path), { raw: true });
      if (content.length > 500000) return reply(res, 413, { error: "File terlalu besar untuk dibuka di editor web." });
      return reply(res, 200, { path, content });
    }

    if (action === "write") {
      if (body.confirm !== true) return reply(res, 400, { error: "Konfirmasi perubahan file diperlukan." });
      const content = String(body.content ?? "");
      if (content.length > 500000) return reply(res, 413, { error: "Ukuran teks maksimal 500 KB." });
      await pteroRequest(config, "/files/write?file=" + encodeURIComponent(path), {
        method: "POST", contentType: "text/plain; charset=utf-8", body: content
      });
      return reply(res, 200, { success: true, message: "File berhasil disimpan.", path });
    }

    if (action === "createFolder") {
      const name = String(body.name || "").trim();
      if (!name || name.length > 100 || /[\\/\0]/.test(name) || name === "." || name === "..") {
        return reply(res, 400, { error: "Nama folder tidak valid." });
      }
      await pteroRequest(config, "/files/create-folder", {
        method: "POST", contentType: "application/json",
        body: JSON.stringify({ root: path, name })
      });
      return reply(res, 200, { success: true, message: "Folder berhasil dibuat." });
    }

    if (action === "rename") {
      if (body.confirm !== true) return reply(res, 400, { error: "Konfirmasi perubahan nama diperlukan." });
      const from = safePath(body.from, false).slice(1);
      const to = safePath(body.to, false).slice(1);
      if (from === to) return reply(res, 400, { error: "Nama file tidak berubah." });
      await pteroRequest(config, "/files/rename", {
        method: "POST", contentType: "application/json",
        body: JSON.stringify({ root: path, files: [{ from, to }] })
      });
      return reply(res, 200, { success: true, message: "Nama file berhasil diubah." });
    }

    if (action === "delete") {
      if (body.confirm !== true) return reply(res, 400, { error: "Konfirmasi penghapusan diperlukan." });
      const files = Array.isArray(body.files) ? body.files.map(item => safePath(item, false).slice(1)) : [];
      if (!files.length || files.length > 20) return reply(res, 400, { error: "Pilih 1 sampai 20 file." });
      await pteroRequest(config, "/files/delete", {
        method: "POST", contentType: "application/json",
        body: JSON.stringify({ root: path, files })
      });
      return reply(res, 200, { success: true, message: "File berhasil dihapus." });
    }

    if (action === "upload") {
      const name = String(body.name || "").trim();
      const base64 = String(body.base64 || "");
      if (!name || name.length > 150 || /[\\/\0]/.test(name) || name === "." || name === "..") {
        return reply(res, 400, { error: "Nama file tidak valid." });
      }
      if (!base64 || base64.length > 2800000) return reply(res, 413, { error: "File maksimal sekitar 2 MB." });
      const bytes = Buffer.from(base64, "base64");
      if (!bytes.length || bytes.length > 2000000) return reply(res, 413, { error: "File maksimal 2 MB." });

      const signed = await pteroRequest(config, "/files/upload?directory=" + encodeURIComponent(path));
      const uploadUrl = signed.attributes?.url;
      if (!uploadUrl || new URL(uploadUrl).protocol !== "https:") throw new Error("URL upload Pterodactyl tidak valid.");
      const form = new FormData();
      form.append("files", new Blob([bytes]), name);
      const uploadResponse = await fetch(uploadUrl, { method: "POST", body: form });
      if (!uploadResponse.ok) throw new Error("Upload gagal (HTTP " + uploadResponse.status + ").");
      return reply(res, 200, { success: true, message: "File berhasil diunggah." });
    }

    return reply(res, 400, { error: "Aksi file tidak dikenal." });
  } catch (error) {
    console.error("Pterodactyl File Manager:", error);
    return reply(res, 500, { error: error.message || "Kesalahan server." });
  }
};
