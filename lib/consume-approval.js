const crypto = require("crypto");

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
function sendError(message, status = 409) {
  const error = new Error(message);
  error.status = status;
  return error;
}
async function db(path, options = {}) {
  const url = String(process.env.SUPABASE_URL || "").replace(/\\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) throw sendError("Konfigurasi database persetujuan belum lengkap.", 503);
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
  if (!response.ok) throw sendError(data?.message || "Database persetujuan gagal: HTTP " + response.status, 503);
  return data;
}
module.exports = async function consumeApproval(req, actionType, requestBody) {
  const body = requestBody && typeof requestBody === "object" ? requestBody : (req.body && typeof req.body === "object" ? req.body : {});
  const approvalId = String(body.approval_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(approvalId)) {
    throw sendError("Persetujuan Telegram wajib diselesaikan sebelum tindakan dijalankan.", 403);
  }

  const auth = String(req.headers.authorization || "");
  const accessToken = auth.replace(/^Bearer\\s+/i, "").trim();
  const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\\/+$/, "");
  const publishable = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
  const ownerEmail = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!accessToken || !supabaseUrl || !publishable || !ownerEmail) {
    throw sendError("Sesi Owner tidak valid atau konfigurasi autentikasi belum lengkap.", 401);
  }
  const userResponse = await fetch(supabaseUrl + "/auth/v1/user", {
    headers: { apikey: publishable, Authorization: "Bearer " + accessToken }
  });
  const user = await userResponse.json().catch(() => ({}));
  if (!userResponse.ok || !user.id || !user.email_confirmed_at ||
      String(user.email || "").toLowerCase() !== ownerEmail) {
    throw sendError("Hanya sesi Owner terverifikasi yang dapat menggunakan persetujuan ini.", 403);
  }

  const expected = { ...body };
  delete expected.approval_id;
  delete expected.confirm;
  const now = new Date().toISOString();
  const query = "darksoul_action_approvals?select=id,payload&id=eq." +
    encodeURIComponent(approvalId) + "&user_id=eq." + encodeURIComponent(user.id) +
    "&action_type=eq." + encodeURIComponent(actionType) +
    "&status=eq.approved&expires_at=gt." + encodeURIComponent(now) + "&result=is.null&limit=1";
  const rows = await db(query);
  if (!Array.isArray(rows) || rows.length !== 1 ||
      JSON.stringify(canonical(rows[0].payload)) !== JSON.stringify(canonical(expected))) {
    throw sendError("Persetujuan tidak ditemukan, sudah dipakai, kedaluwarsa, atau isi tindakan berbeda dari yang disetujui.", 409);
  }

  const consumed = await db(
    "darksoul_action_approvals?id=eq." + encodeURIComponent(approvalId) +
    "&user_id=eq." + encodeURIComponent(user.id) +
    "&action_type=eq." + encodeURIComponent(actionType) +
    "&status=eq.approved&expires_at=gt." + encodeURIComponent(now) + "&result=is.null",
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        result: {
          consumed: true,
          consumed_at: now,
          payload_sha256: crypto.createHash("sha256").update(JSON.stringify(canonical(expected))).digest("hex")
        }
      })
    }
  );
  if (!Array.isArray(consumed) || consumed.length !== 1) {
    throw sendError("Persetujuan ini sudah digunakan oleh permintaan lain.", 409);
  }
  return { approval_id: approvalId, user_id: user.id };
};
