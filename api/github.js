const crypto = require("crypto");
const { getGithubToken } = require("./_github-user");
const consumeApproval = require("../lib/consume-approval");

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

async function githubRequest(path, token, options = {}) {
  const response = await fetch("https://api.github.com" + path, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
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
    if (!isOwner(user)) return send(res, 403, { error: "Hanya akun Owner terverifikasi yang dapat menjalankan tindakan GitHub." });

    let body = req.body || {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); }
      catch { return send(res, 400, { error: "Format JSON tidak valid." }); }
    }

    const action = body.action;
    if (!["repositories", "read_file", "write_file", "delete_file", "rename_file", "create_pull_request", "create_repository", "run_file"].includes(action)) {
      return send(res, 400, { error: "Aksi GitHub tidak dikenal." });
    }

    const connected = await getGithubToken(user.id);
    if (!connected) return send(res, 403, { error: "Hubungkan akun GitHub milikmu terlebih dahulu." });
    const token = connected.token;
    const branch = "ai/fattsxion-" + String(user.id).slice(0, 8);
    if (["write_file", "delete_file", "rename_file", "create_pull_request", "create_repository", "run_file"].includes(action)) {
      await consumeApproval(req, "github", body);
    }

    if (action === "create_repository") {
      if (body.confirm !== true) return send(res, 400, { error: "Pembuatan repository belum dikonfirmasi." });
      const name = String(body.name || "").trim();
      if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name) || name === "." || name === "..") {
        return send(res, 400, { error: "Nama repository tidak valid. Gunakan 1-100 karakter berupa huruf, angka, titik, garis bawah, atau tanda hubung." });
      }
      const description = String(body.description || "").trim().slice(0, 350);
      const isPrivate = body.private !== false;
      const created = await githubRequest("/user/repos", token, {
        method: "POST",
        body: JSON.stringify({ name, description, private: isPrivate, auto_init: true })
      });
      return send(res, 201, {
        success: true, action, repository: created.full_name, name: created.name,
        private: created.private, html_url: created.html_url, default_branch: created.default_branch
      });
    }

    if (action === "repositories") {
      const repos = await githubRequest("/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member", token);
      return send(res, 200, {
        repositories: (Array.isArray(repos) ? repos : []).map(repo => ({
          full_name: repo.full_name,
          name: repo.name,
          private: repo.private,
          default_branch: repo.default_branch,
          description: repo.description,
          html_url: repo.html_url
        })),
        total_count: Array.isArray(repos) ? repos.length : 0
      });
    }

    if (action === "run_file") {
      if (body.confirm !== true) return send(res, 400, { error: "Eksekusi belum dikonfirmasi." });
      const repository = String(body.repository || "");
      const filePath = String(body.path || "");
      const runtime = String(body.runtime || "");
      const safePath = filePath.length > 0 && filePath.length <= 300 && !filePath.startsWith("/") &&
        !filePath.split("/").some(part => !part || part === "." || part === "..") &&
        !/(^|\/)(\.env(?:\..*)?|.*\.(?:pem|key)|secrets?|credentials?|\.git|\.github)(\/|$)/i.test(filePath);
      const runtimeValid = (runtime === "python" && /\.py$/i.test(filePath)) ||
        (runtime === "node" && /\.(?:js|mjs|cjs)$/i.test(filePath));
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !safePath || !runtimeValid) {
        return send(res, 400, { error: "Repository, path, atau runtime tidak valid. Runtime hanya Python (.py) atau Node.js (.js, .mjs, .cjs)." });
      }
      const repositoryInfo = await githubRequest("/repos/" + repository, token);
      const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
      const source = await githubRequest("/repos/" + repository + "/contents/" + encodedPath + "?ref=" + encodeURIComponent(repositoryInfo.default_branch), token);
      if (Array.isArray(source) || source.type !== "file" || Number(source.size || 0) > 262144) {
        return send(res, 400, { error: "Target harus satu file teks maksimal 256 KB pada branch default." });
      }
      const workflow = await githubRequest("/repos/" + repository + "/actions/workflows/darksoul-run-file.yml", token);
      if (!workflow?.id) return send(res, 503, { error: "Workflow runner DarkSoul belum tersedia di repository." });
      await githubRequest("/repos/" + repository + "/actions/workflows/darksoul-run-file.yml/dispatches", token, {
        method: "POST",
        body: JSON.stringify({ ref: repositoryInfo.default_branch, inputs: { path: filePath, runtime } })
      });
      return send(res, 202, { success: true, action, repository, path: filePath, runtime, ref: repositoryInfo.default_branch, status: "queued", message: "Workflow eksekusi berhasil dikirim ke GitHub Actions. Pantau tab Actions pada repository." });
    }

    if (action === "write_file") {
      if (body.confirm !== true) {
        return send(res, 400, { error: "Perubahan belum dikonfirmasi. Kirim confirm: true setelah pengguna menyetujui ringkasan perubahan." });
      }

      const repository = String(body.repository || "");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return send(res, 400, { error: "Nama repository tidak valid." });

      const filePath = String(body.path || "").replace(/^\/+/, "");
      const content = body.content;
      const forbiddenPath = /(^|\/)(\.env(?:\..*)?|.*\.(?:pem|key)|secrets?|credentials?)(\/|$)/i;
      if (!filePath || filePath.length > 500 ||
          filePath.split("/").some(part => !part || part === "." || part === "..") ||
          forbiddenPath.test(filePath) ||
          /(^|\/)\.git(\/|$)/i.test(filePath)) {
        return send(res, 400, { error: "Path file tidak valid atau termasuk file rahasia yang dilindungi." });
      }
      if (typeof content !== "string" || content.length > 400000) {
        return send(res, 400, { error: "Isi file harus berupa teks dan maksimal 400 KB." });
      }

      const repositoryInfo = await githubRequest("/repos/" + repository, token);
      try {
        await githubRequest("/repos/" + repository + "/branches/" + encodeURIComponent(branch), token);
      } catch (error) {
        if (error.status !== 404) throw error;
        await githubRequest("/repos/" + repository + "/git/ref/heads/" +
          encodeURIComponent(repositoryInfo.default_branch), token);
        const baseRef = await githubRequest("/repos/" + repository + "/git/ref/heads/" +
          encodeURIComponent(repositoryInfo.default_branch), token);
        await githubRequest("/repos/" + repository + "/git/refs", token, {
          method: "POST",
          body: JSON.stringify({
            ref: "refs/heads/" + branch,
            sha: baseRef.object.sha
          })
        });
      }

      const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
      let currentSha = null;
      try {
        const existing = await githubRequest(
          "/repos/" + repository + "/contents/" + encodedPath + "?ref=" + encodeURIComponent(branch),
          token
        );
        if (Array.isArray(existing) || existing.type !== "file") {
          return send(res, 400, { error: "Path yang dituju bukan file biasa." });
        }
        currentSha = existing.sha;
      } catch (error) {
        if (error.status !== 404) throw error;
      }

      const payload = {
        message: String(body.message || (currentSha ? "AI: update " : "AI: create ") + filePath).slice(0, 120),
        content: Buffer.from(content, "utf8").toString("base64"),
        branch
      };
      if (currentSha) payload.sha = currentSha;

      const saved = await githubRequest(
        "/repos/" + repository + "/contents/" + encodedPath,
        token,
        { method: "PUT", body: JSON.stringify(payload) }
      );
      return send(res, 200, {
        success: true,
        action: currentSha ? "updated" : "created",
        repository,
        path: filePath,
        branch,
        commit_sha: saved.commit?.sha || null,
        file_url: saved.content?.html_url || null,
        pull_request_required: true
      });
    }


    if (["delete_file", "rename_file", "create_pull_request"].includes(action)) {
      if (body.confirm !== true) return send(res, 400, { error: "Tindakan belum dikonfirmasi." });
      const repository = String(body.repository || "");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return send(res, 400, { error: "Nama repository tidak valid." });
      const repositoryInfo = await githubRequest("/repos/" + repository, token);
      if (action === "create_pull_request") {
        const title = String(body.title || "Perubahan AI GEMEES").trim().slice(0, 240);
        const description = String(body.body || "Perubahan AI GEMEES untuk ditinjau Owner.").slice(0, 5000);
        const pr = await githubRequest("/repos/" + repository + "/pulls", token, {
          method: "POST",
          body: JSON.stringify({ title, body: description, head: branch, base: repositoryInfo.default_branch, draft: true })
        });
        return send(res, 200, { success: true, action, number: pr.number, url: pr.html_url, state: pr.state, draft: pr.draft });
      }
      const safePath = value => {
        const p = String(value || "").replace(/^\/+/, "");
        const forbidden = /(^|\/)(\.env(?:\..*)?|.*\.(?:pem|key)|secrets?|credentials?)(\/|$)/i;
        if (!p || p.length > 500 || p.split("/").some(part => !part || part === "." || part === "..") || forbidden.test(p) || /(^|\/)\.git(\/|$)/i.test(p)) return null;
        return p;
      };
      const sourcePath = safePath(body.path);
      if (!sourcePath) return send(res, 400, { error: "Path tidak valid atau dilindungi." });
      const encoded = p => p.split("/").map(encodeURIComponent).join("/");
      const source = await githubRequest("/repos/" + repository + "/contents/" + encoded(sourcePath) + "?ref=" + encodeURIComponent(branch), token);
      if (Array.isArray(source) || source.type !== "file") return send(res, 400, { error: "Path sumber bukan file biasa." });
      if (action === "delete_file") {
        const deleted = await githubRequest("/repos/" + repository + "/contents/" + encoded(sourcePath), token, {
          method: "DELETE",
          body: JSON.stringify({ message: String(body.message || "AI: delete " + sourcePath).slice(0, 120), sha: source.sha, branch })
        });
        return send(res, 200, { success: true, action, repository, path: sourcePath, branch, commit_sha: deleted.commit?.sha || null });
      }
      if (action === "rename_file" && (typeof source.content !== "string" || Number(source.size || 0) > 400000)) {
        return send(res, 413, { error: "File terlalu besar atau tidak tersedia sebagai teks untuk dipindahkan." });
      }
      const destinationPath = safePath(body.new_path);
      if (!destinationPath || destinationPath === sourcePath) return send(res, 400, { error: "Path tujuan tidak valid." });
      try {
        await githubRequest("/repos/" + repository + "/contents/" + encoded(destinationPath) + "?ref=" + encodeURIComponent(branch), token);
        return send(res, 409, { error: "File tujuan sudah ada." });
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      const created = await githubRequest("/repos/" + repository + "/contents/" + encoded(destinationPath), token, {
        method: "PUT",
        body: JSON.stringify({ message: String(body.message || "AI: rename " + sourcePath + " to " + destinationPath).slice(0, 120), content: source.content, branch })
      });
      try {
        await githubRequest("/repos/" + repository + "/contents/" + encoded(sourcePath), token, {
          method: "DELETE",
          body: JSON.stringify({ message: String(body.message || "AI: remove old path " + sourcePath).slice(0, 120), sha: source.sha, branch })
        });
      } catch (error) {
        console.error("Rename cleanup failed:", error.message);
        return send(res, 502, { error: "File tujuan dibuat, tetapi file sumber gagal dihapus. Periksa branch." });
      }
      return send(res, 200, { success: true, action, repository, path: sourcePath, new_path: destinationPath, branch, commit_sha: created.commit?.sha || null });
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
