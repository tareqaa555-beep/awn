// ============================================================
// عون — واجهة الذكاء الاصطناعي (Vercel Serverless Function)
// المفتاح السري OPENROUTER_API_KEY يبقى في بيئة Vercel فقط —
// لا يُكتب أبداً في الكود أو GitHub.
// ------------------------------------------------------------
// متغيرات البيئة في Vercel (project awn-ten > Settings >
// Environment Variables):
//   OPENROUTER_API_KEY  (إجباري لعمل الذكاء الحي)
//   AI_MODEL            (اختياري — افتراضي openai/gpt-4o-mini)
//   SUPABASE_URL        (اختياري — يُقرأ من supabase-config.js إن غاب)
//   SUPABASE_ANON_KEY   (اختياري — يُقرأ من supabase-config.js إن غاب)
// الحدود اليومية: مجاني 20 رسالة، Pro ‏200، Team ‏1000.
// ============================================================

const FREE_LIMIT = 20;
const PRO_LIMIT = 200;
const TEAM_LIMIT = 1000;

function supaConfig() {
  let url = process.env.SUPABASE_URL || "";
  let anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) {
    try {
      const cfg = require("../supabase-config.js");
      if (cfg && cfg.url) url = url || cfg.url;
      if (cfg && cfg.anonKey) anonKey = anonKey || cfg.anonKey;
    } catch (e) { /* يُستخدم env فقط */ }
  }
  return { url: url.replace(/\/$/, ""), anonKey };
}

async function supaFetch(url, anonKey, token, options) {
  const res = await fetch(url, Object.assign({}, options || {}, {
    headers: Object.assign({
      "apikey": anonKey,
      "Authorization": "Bearer " + token,
      "Content-Type": "application/json"
    }, (options && options.headers) || {})
  }));
  return res;
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const apiKey = process.env.OPENROUTER_API_KEY || "";
  if (!apiKey) {
    // بدون مفتاح: الواجهة ترجع للمحاكاة المحلية
    res.status(503).json({ error: "ai_not_configured" });
    return;
  }

  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) {
    res.status(401).json({ error: "not_logged_in" });
    return;
  }

  const cfg = supaConfig();
  if (!cfg.url || !cfg.anonKey) {
    res.status(503).json({ error: "supabase_not_configured" });
    return;
  }

  // 1) التحقق من المستخدم عبر توكنه
  let user;
  try {
    const uRes = await supaFetch(cfg.url + "/auth/v1/user", cfg.anonKey, token);
    if (!uRes.ok) {
      res.status(401).json({ error: "invalid_token" });
      return;
    }
    user = await uRes.json();
  } catch (e) {
    res.status(502).json({ error: "auth_check_failed" });
    return;
  }
  if (!user || !user.id) {
    res.status(401).json({ error: "invalid_token" });
    return;
  }

  // 2) خطة المستخدم + استهلاك اليوم (عبر RLS: صفّه فقط)
  const today = new Date().toISOString().slice(0, 10);
  let plan = "free";
  let used = 0;
  try {
    const pRes = await supaFetch(
      cfg.url + "/rest/v1/profiles?select=plan&id=eq." + user.id,
      cfg.anonKey, token
    );
    if (pRes.ok) {
      const rows = await pRes.json();
      if (Array.isArray(rows) && rows[0] && rows[0].plan) plan = rows[0].plan;
    }
    const uRes2 = await supaFetch(
      cfg.url + "/rest/v1/ai_usage?select=messages&user_id=eq." + user.id + "&usage_date=eq." + today,
      cfg.anonKey, token,
      { headers: { "Accept": "application/vnd.pgrst.object+json" } }
    );
    if (uRes2.ok) {
      const row = await uRes2.json();
      if (row && typeof row.messages === "number") used = row.messages;
    }
  } catch (e) { /* نتابع بالحدود الافتراضية */ }

  const limit = plan === "pro" ? PRO_LIMIT : (plan === "team" ? TEAM_LIMIT : FREE_LIMIT);
  if (used >= limit) {
    res.status(429).json({ error: "limit_reached", plan, limit });
    return;
  }

  // 3) رسائل الواجهة
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const incoming = (body && Array.isArray(body.messages)) ? body.messages : [];
  const clean = incoming
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-10)
    .map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (!clean.length) {
    res.status(400).json({ error: "empty_messages" });
    return;
  }

  const model = process.env.AI_MODEL || "openai/gpt-4o-mini";
  const messages = [
    {
      role: "system",
      content: "أنت عون، مساعد ذكي عربي بلهجة يمنية مهذبة. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة."
    }
  ].concat(clean);

  // 4) استدعاء OpenRouter (مزوّد قابل للتبديل عبر AI_MODEL)
  let reply = "";
  try {
    const orRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey,
        "HTTP-Referer": "https://awn-ten.vercel.app",
        "X-Title": "Awn عون"
      },
      body: JSON.stringify({ model, messages, max_tokens: 700 })
    });
    if (!orRes.ok) {
      res.status(502).json({ error: "provider_error", status: orRes.status });
      return;
    }
    const data = await orRes.json();
    reply = data && data.choices && data.choices[0] && data.choices[0].message
      ? (data.choices[0].message.content || "")
      : "";
  } catch (e) {
    res.status(502).json({ error: "provider_unreachable" });
    return;
  }
  if (!reply) {
    res.status(502).json({ error: "empty_reply" });
    return;
  }

  // 5) تسجيل الاستهلاك (صف اليوم)
  try {
    // محاولة تحديث أولاً، وإن لم يوجد صف يُدرج
    const upRes = await supaFetch(
      cfg.url + "/rest/v1/ai_usage?user_id=eq." + user.id + "&usage_date=eq." + today,
      cfg.anonKey, token,
      { method: "PATCH", body: JSON.stringify({ messages: used + 1, provider: model }) }
    );
    if (!upRes.ok || used === 0) {
      await supaFetch(
        cfg.url + "/rest/v1/ai_usage?select=id",
        cfg.anonKey, token,
        {
          method: "POST",
          headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ user_id: user.id, usage_date: today, messages: used + 1, provider: model })
        }
      );
    }
  } catch (e) { /* لا نوقف الرد بسبب خطأ تسجيل */ }

  res.status(200).json({ reply });
};
