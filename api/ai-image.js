// ============================================================
// عون — توليد الصور والتصاميم (Vercel Serverless Function)
// المزوّد: Google Gemini مباشرة (نفس مفتاح GEMINI_API_KEY في
// بيئة Vercel — لا يُكتب أبدًا في الكود أو GitHub).
// POST {prompt} + Bearer <Supabase JWT>  →  {image, mime, model}
// سلسلة نماذج احتياطية: gemini-2.5-flash-image ثم
// gemini-3-pro-image-preview ثم gemini-2.0-flash-preview-image-generation
// ============================================================

const FREE_LIMIT = 20;
const PRO_LIMIT = 200;
const TEAM_LIMIT = 1000;
const IMAGE_MODELS = [
  "gemini-2.5-flash-image",
  "gemini-3-pro-image-preview",
  "gemini-2.0-flash-preview-image-generation"
];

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

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!apiKey) {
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

  // 2) الوصف المطلوب
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const prompt = (body && typeof body.prompt === "string") ? body.prompt.trim().slice(0, 600) : "";
  if (prompt.length < 2) {
    res.status(400).json({ error: "empty_prompt" });
    return;
  }

  // 3) خطة المستخدم + استهلاك اليوم (الصورة تُحسب كرسالة واحدة)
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

  // 4) التوليد عبر Gemini مع نماذج احتياطية بالترتيب
  let image = null, mime = "", usedModel = "", lastErr = "";
  for (const model of IMAGE_MODELS) {
    try {
      const gRes = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
          })
        }
      );
      if (!gRes.ok) {
        if (gRes.status === 401 || gRes.status === 403) { lastErr = "key_rejected"; break; }
        if (gRes.status === 429) { lastErr = "quota"; break; }
        lastErr = "status_" + gRes.status;
        continue;
      }
      const data = await gRes.json();
      const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content
        ? (data.candidates[0].content.parts || [])
        : [];
      const imgPart = parts.find(p => p && p.inlineData && p.inlineData.data);
      if (imgPart) {
        image = imgPart.inlineData.data;
        mime = imgPart.inlineData.mimeType || "image/png";
        usedModel = model;
        break;
      }
      lastErr = "no_image";
    } catch (e) {
      lastErr = "network";
    }
  }

  if (!image) {
    res.status(502).json({ error: "image_failed", detail: lastErr });
    return;
  }

  // 5) تسجيل الاستهلاك (صف اليوم)
  try {
    const upRes = await supaFetch(
      cfg.url + "/rest/v1/ai_usage?user_id=eq." + user.id + "&usage_date=eq." + today,
      cfg.anonKey, token,
      { method: "PATCH", body: JSON.stringify({ messages: used + 1, provider: usedModel }) }
    );
    if (!upRes.ok || used === 0) {
      await supaFetch(
        cfg.url + "/rest/v1/ai_usage?select=id",
        cfg.anonKey, token,
        {
          method: "POST",
          headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ user_id: user.id, usage_date: today, messages: used + 1, provider: usedModel })
        }
      );
    }
  } catch (e) { /* لا نوقف الرد بسبب خطأ تسجيل */ }

  res.status(200).json({ image, mime, model: usedModel });
};
