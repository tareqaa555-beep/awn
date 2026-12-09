// Awn Telegram account linking API (Vercel serverless). Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, TELEGRAM_BOT_TOKEN
// marker: telegramLinkFix-20261210
function cfgGet() {
  let url = String(process.env.SUPABASE_URL || "").trim();
  let anon = String(process.env.SUPABASE_ANON_KEY || "").trim();
  if (!url || !anon) {
    try {
      const c = require("../supabase-config.js");
      if (c && c.url) url = url || String(c.url).trim();
      if (c && c.anonKey) anon = anon || String(c.anonKey).trim();
    } catch (e) {}
  }
  return { url: url.replace(/\/$/, ""), anon, svc: String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim() };
}
async function db(cfg, path, method, body) {
  const headers = { apikey: cfg.svc, "Content-Type": "application/json", Prefer: "return=representation" };
  if (/^eyJ/.test(cfg.svc)) headers.Authorization = "Bearer " + cfg.svc;
  let res;
  try {
    res = await fetch(cfg.url + "/rest/v1/" + path, {
      method: method || "GET",
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    return { ok: false, status: 0, data: { message: "network_error" } };
  }
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) { try { console.error("[telegram-link] db http", res.status, path.split("?")[0], "url_host=" + urlHost(cfg), "key_kind=" + keyKind(cfg.svc), "key_len=" + cfg.svc.length, JSON.stringify(data).slice(0, 400)); } catch (e2) {} }
  return { ok: res.ok, status: res.status, data };
}
function arr(d) { return Array.isArray(d) ? d : []; }
function dbDiag(s) {
  const d = (s && s.data) || {};
  const code = d.code ? String(d.code) : "nocode";
  const msg = d.message ? String(d.message).replace(/\s+/g, " ").slice(0, 120) : "no_message";
  let mapped = code;
  if (s && s.status === 401 && /invalid authentication credentials/i.test(msg)) mapped = "bad_service_key";
  if (s && s.status === 401 && /no api key/i.test(msg)) mapped = "no_api_key";
  return ((s && s.status) || "?") + ":" + mapped + ":" + msg;
}
function urlHost(cfg) { try { return new URL(cfg.url).hostname.split(".")[0]; } catch (e) { return "parse_fail"; } }
function keyKind(svc) { const k = String(svc || ""); if (!k) return "missing"; if (/^eyJ/.test(k)) return "legacy_eyJ"; if (/^sb_secret_/.test(k)) return "sb_secret"; return "other"; }
// الدور داخل JWT — للتشخيص فقط: service_role = المفتاح الخدمي الصحيح، و anon = أن اللصق كان مفتاحًا عامًا (b64 payload فقط، لا أسرار)
function keyRole(svc) {
  const k = String(svc || "");
  if (!k) return "missing";
  if (/^sb_secret_/.test(k)) return "sb_secret";
  if (!/^eyJ/.test(k)) return "other";
  try {
    const parts = k.split(".");
    if (parts.length < 2) return "jwt_bad";
    let b = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b.length % 4) b += "=";
    const p = JSON.parse(Buffer.from(b, "base64").toString("utf8"));
    const role = p && p.role ? String(p.role).replace(/[^a-z_]/gi, "").slice(0, 24) : "";
    return role || "jwt_norole";
  } catch (e) { return "jwt_parse_fail"; }
}
function dbMsg(s, cfg) { return dbDiag(s) + " url_host=" + urlHost(cfg || {}) + " key_kind=" + keyKind(cfg && cfg.svc) + " key_role=" + keyRole(cfg && cfg.svc) + " key_len=" + String((cfg && cfg.svc) || "").length; }

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function genCode() {
  const b = require("crypto").randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[b[i] % ALPHABET.length];
  return s;
}
let botUsernameCache = null;
async function botUsername(tgToken) {
  if (botUsernameCache) return botUsernameCache;
  if (!tgToken) return null;
  try {
    const r = await fetch("https://api.telegram.org/bot" + tgToken + "/getMe");
    if (r.ok) {
      const d = await r.json();
      if (d && d.result && d.result.username) { botUsernameCache = d.result.username; return botUsernameCache; }
    }
  } catch (e) {}
  return null;
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") { res.status(405).json({ error: "method_not_allowed" }); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const action = body && body.action;
  const cfg = cfgGet();
  if (!cfg.url || !cfg.anon || !cfg.svc) { res.status(503).json({ error: "telegram_link_not_configured" }); return; }
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) { res.status(401).json({ error: "not_logged_in" }); return; }
  let me = null;
  try {
    const vr = await fetch(cfg.url + "/auth/v1/user", { headers: { apikey: cfg.anon, Authorization: "Bearer " + token } });
    if (vr.ok) me = await vr.json();
  } catch (e) {}
  if (!me || !me.id) { res.status(401).json({ error: "invalid_token" }); return; }
  const myId = me.id;
  const done = (o) => res.status(200).json(o);
  try {
    if (action === "status") {
      const s = await db(cfg, "telegram_links?select=id,linked_at&user_id=eq." + myId + "&chat_id=not.is.null", "GET", null);
      if (!s.ok) return res.status(503).json({ error: "db_error: " + dbMsg(s, cfg) });
      const rows = arr(s.data);
      return done({ linked: rows.length > 0, linkedAt: rows.length ? rows[0].linked_at : null });
    }
    if (action === "create") {
      // أكواد انتظارية قديمة لنفس المستخدم لا حاجة لها
      await db(cfg, "telegram_links?user_id=eq." + myId + "&chat_id=is.null", "DELETE", null);
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = genCode();
        const ins = await db(cfg, "telegram_links", "POST", { code: code, user_id: myId });
        if (ins.ok) {
          const tgToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
          const uname = await botUsername(tgToken);
          const link = uname ? "https://t.me/" + uname + "?start=awn_" + code : null;
          return done({ ok: true, code: code, link: link, expiresInSec: 600 });
        }
        if (ins.status !== 409) return res.status(503).json({ error: "db_error: " + dbMsg(ins, cfg) });
      }
      return res.status(503).json({ error: "code_gen_failed" });
    }
    return res.status(400).json({ error: "unknown_action" });
  } catch (e) {
    console.error("[telegram-link] exception", e && e.message);
    return res.status(500).json({ error: "server_error" });
  }
};
