// ============================================================
// عون — أدوات Google OAuth المشتركة (وحدة داخلية، ليست مسارًا)
// - التحقق من توكن Supabase للمستخدم
// - قراءة/حفظ توكنات Google من public.google_tokens (service_role فقط)
// - تجديد access_token تلقائيًا عبر refresh_token
// متغيرات Vercel (لا تُكتب أبدًا في الكود أو GitHub):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
//   SUPABASE_SERVICE_ROLE_KEY   (سري — للخادم فقط)
// ============================================================

function supaConfig() {
  let url = process.env.SUPABASE_URL || "";
  let anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) {
    try {
      const cfg = require("../supabase-config.js");
      if (cfg && cfg.url) url = url || cfg.url;
      if (cfg && cfg.anonKey) anonKey = anonKey || cfg.anonKey;
    } catch (e) { /* env فقط */ }
  }
  return { url: url.replace(/\/$/, ""), anonKey };
}

function serviceKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}

async function supaFetch(url, key, token, options) {
  const res = await fetch(url, Object.assign({}, options || {}, {
    headers: Object.assign(
      { apikey: key, "Content-Type": "application/json" },
      token ? { Authorization: "Bearer " + token } : {},
      (options && options.headers) || {}
    )
  }));
  return res;
}

// تحقق من توكن مستخدم Supabase عبر الشارة (Authorization: Bearer <jwt>)
async function verifyUser(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return { error: "not_logged_in", status: 401 };
  const cfg = supaConfig();
  if (!cfg.url || !cfg.anonKey) return { error: "supabase_not_configured", status: 503 };
  try {
    const r = await supaFetch(cfg.url + "/auth/v1/user", cfg.anonKey, token);
    if (!r.ok) return { error: "invalid_token", status: 401 };
    const user = await r.json();
    if (!user || !user.id) return { error: "invalid_token", status: 401 };
    return { user, token, cfg };
  } catch (e) {
    return { error: "auth_check_failed", status: 502 };
  }
}

async function loadTokens(userId) {
  const cfg = supaConfig();
  const srv = serviceKey();
  if (!cfg.url || !srv) return null;
  try {
    const r = await supaFetch(
      cfg.url + "/rest/v1/google_tokens?select=*&user_id=eq." + encodeURIComponent(userId),
      srv, srv
    );
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (e) { return null; }
}

async function saveTokens(row) {
  const cfg = supaConfig();
  const srv = serviceKey();
  if (!cfg.url || !srv) return false;
  try {
    const r = await supaFetch(cfg.url + "/rest/v1/google_tokens", srv, srv, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(row)
    });
    return r.ok;
  } catch (e) { return false; }
}

// توكن وصول صالح: إن انتهى أو اقترب انتهاؤه نجدّده بـ refresh_token ونحفظه
async function validAccessToken(userId) {
  const row = await loadTokens(userId);
  if (!row || !row.access_token) return null;
  const exp = row.expires_at ? new Date(row.expires_at).getTime() : 0;
  if (Date.now() < exp - 5 * 60 * 1000) return row.access_token;
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  if (!row.refresh_token || !clientId || !clientSecret) return row.access_token;
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: row.refresh_token,
        grant_type: "refresh_token"
      }).toString()
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (!data || !data.access_token) return null;
    const newExp = data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : row.expires_at;
    await saveTokens({
      user_id: userId,
      access_token: data.access_token,
      refresh_token: data.refresh_token || row.refresh_token,
      scope: data.scope || row.scope,
      expires_at: newExp
    });
    return data.access_token;
  } catch (e) { return null; }
}

function b64urlEncode(raw) {
  return Buffer.from(raw, "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  let b = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  return Buffer.from(b, "base64").toString("utf8");
}

module.exports = {
  supaConfig, serviceKey, supaFetch, verifyUser,
  loadTokens, saveTokens, validAccessToken,
  b64urlEncode, b64urlDecode
};
