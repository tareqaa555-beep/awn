// ============================================================
// عون — إرسال تلغرام بموافقة (marker: awnSendFix-20261210)
// POST /api/telegram-send  { confirm:true, to:"self"|email|name, text }
// يتطلب: Authorization: Bearer <توكن Supabase للمستخدم>
// قواعد صارمة:
// - لا إرسال أبدًا بدون confirm === true من الواجهة (بعد موافقة المستخدم).
// - لا يُقبل أي chat_id من الواجهة إطلاقًا — المستلم يُحلّ من telegram_links.
// - يُرسل فقط إلى شات المرسل المربوط نفسه، أو إلى مستخدم عون آخر مربوط بالبوت.
// متغيرات Vercel: TELEGRAM_BOT_TOKEN, SUPABASE_URL,
//   SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (سرية — للخادم فقط)
// ============================================================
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
  if (!res.ok) { try { console.error("[telegram-send] db http", res.status, path.split("?")[0]); } catch (e2) {} }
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
async function chatForUser(cfg, uid) {
  const s = await db(cfg, "telegram_links?select=chat_id&user_id=eq." + uid + "&chat_id=not.is.null&limit=1", "GET", null);
  if (!s.ok) return { error: "db_error: " + dbDiag(s), status: 503 };
  const rows = arr(s.data);
  const chatId = rows.length && rows[0].chat_id ? String(rows[0].chat_id) : null;
  return { chatId: chatId };
}
module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") { res.status(405).json({ error: "method_not_allowed" }); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  // بوابة الموافقة: لا إرسال صامت أبدًا
  if (!body || body.confirm !== true) { res.status(400).json({ error: "approval_required" }); return; }
  const text = String(body.text || "").trim();
  if (!text) { res.status(400).json({ error: "missing_text" }); return; }
  if (text.length > 4000) { res.status(400).json({ error: "text_too_long" }); return; }
  const cfg = cfgGet();
  if (!cfg.url || !cfg.anon || !cfg.svc) { res.status(503).json({ error: "telegram_send_not_configured" }); return; }
  const tgToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!tgToken) { res.status(503).json({ error: "telegram_send_not_configured" }); return; }
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) { res.status(401).json({ error: "not_logged_in" }); return; }
  let me = null;
  try {
    const vr = await fetch(cfg.url + "/auth/v1/user", { headers: { apikey: cfg.anon, Authorization: "Bearer " + token } });
    if (vr.ok) me = await vr.json();
  } catch (e) {}
  if (!me || !me.id) { res.status(401).json({ error: "invalid_token" }); return; }
  try {
    // شات المرسل المربوط
    const mine = await chatForUser(cfg, me.id);
    if (mine.error) { res.status(mine.status).json({ error: mine.error }); return; }
    const toRaw = String(body.to || "self").trim();
    let targetChat = null;
    let recipientLabel = "نفسك";
    if (!toRaw || toRaw === "self" || toRaw.toLowerCase() === "self") {
      targetChat = mine.chatId;
      if (!targetChat) { res.status(404).json({ error: "telegram_not_linked", hint: "اربط تلغرام من الإعدادات أولًا" }); return; }
    } else {
      // مستخدم عون آخر: بحث بالبريد أولًا ثم بالاسم المعروض
      const isEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(toRaw);
      const col = isEmail ? "email" : "display_name";
      const s = await db(cfg, "profiles?select=id,email,display_name&" + col + "=ilike." + encodeURIComponent(toRaw) + "&limit=3", "GET", null);
      if (!s.ok) { res.status(503).json({ error: "db_error: " + dbDiag(s) }); return; }
      const rows = arr(s.data);
      if (!rows.length) { res.status(404).json({ error: "recipient_not_found" }); return; }
      if (rows.length > 1 && !isEmail) { res.status(400).json({ error: "recipient_ambiguous" }); return; }
      const recipient = rows[0];
      recipientLabel = recipient.display_name || recipient.email || toRaw;
      if (String(recipient.id) === String(me.id)) {
        targetChat = mine.chatId;
        if (!targetChat) { res.status(404).json({ error: "telegram_not_linked", hint: "اربط تلغرام من الإعدادات أولًا" }); return; }
      } else {
        const theirs = await chatForUser(cfg, recipient.id);
        if (theirs.error) { res.status(theirs.status).json({ error: theirs.error }); return; }
        targetChat = theirs.chatId;
        if (!targetChat) { res.status(404).json({ error: "recipient_not_linked", hint: "المستلم لم يربط تلغرام بالبوت بعد" }); return; }
      }
    }
    // الإرسال الفعلي عبر Bot API — النتيجة الحقيقية تُرجع للمستخدم
    const r = await fetch("https://api.telegram.org/bot" + tgToken + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: targetChat, text: text.slice(0, 4096) })
    });
    if (!r.ok) {
      let detail = "";
      try { detail = String(await r.text()).slice(0, 200); } catch (e2) {}
      console.error("[telegram-send] bot api failed", r.status, detail.replace(/\d{6,}:[A-Za-z0-9_-]{20,}/g, "[token]"));
      res.status(502).json({ error: "telegram_send_failed", status: r.status });
      return;
    }
    res.status(200).json({ sent: true, channel: "telegram", recipient: recipientLabel });
  } catch (e) {
    console.error("[telegram-send] exception", e && e.message);
    res.status(500).json({ error: "server_error" });
  }
};
