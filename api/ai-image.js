// ============================================================
// عون — توليد الصور والتصاميم (Vercel Serverless Function)
// المزوّد: Google Gemini مباشرة (نفس مفتاح GEMINI_API_KEY في
// بيئة Vercel — لا يُكتب أبدًا في الكود أو GitHub).
// POST {prompt} + Bearer <Supabase JWT>  →  {image, mime, model}
// سلسلة نماذج احتياطية لأخطاء النموذج (404/403/429) لأن الأسماء
// والتوفر قد تختلف بحسب المفتاح؛ أخطاء النموذج القيّدة لا توقف الرحلة.
// Google endpoint versions: v1beta and v1
// ============================================================

const FREE_LIMIT = 20;
const PRO_LIMIT = 200;
const TEAM_LIMIT = 1000;
const IMAGE_MODELS = [
  "gemini-3.1-flash-image",
  "gemini-3-pro-image",
  "gemini-2.5-flash-image",
  "gemini-3-pro-image-preview",
  "gemini-2.0-flash-preview-image-generation"
];
const IMAGEN_MODELS = ["imagen-4.0-generate-001", "imagen-4.0-fast-generate-001"];
const GOOGLE_API_BASES = ["v1beta", "v1"];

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
  // الأسباب الشائعة للفشل المحلي-السابق: عدم إرجاع خطأ Google الحقيقي،
  // والتوقف عند 403/429 بدل المحاولة في النموذج أو النسخة التالية،
  // وتغيير أولوية/توفر أسماء النماذج. لذلك نجرّب كل نموذج × كل نسخة،
  // ونحتفظ برسالة الخطأ الحقيقية (آمنة، بلا مفتاح) بعد كل محاولة.
  let image = null, mime = "", usedModel = "";
  const attempts = [];
  function safeErrText(x) {
    let t = "";
    try { t = String(x && x.error && x.error.message ? x.error.message : (x && x.message ? x.message : "")); } catch (e) { t = ""; }
    t = t.replace(/key=[^\s&"']+/gi, "key=[REDACTED]").replace(/AIza[^\s"'&]+/g, "[REDACTED]").trim();
    return t.slice(0, 220);
  }
  function imageFromGoogleData(data, model, status, attempt) {
    const cands = data && Array.isArray(data.candidates) ? data.candidates : [];
    const cand = cands[0] || null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    for (const p of parts) {
      const id = p && (p.inlineData || p.inline_data);
      if (id && id.data) return { image: id.data, mime: id.mimeType || id.mime_type || "image/png" };
      if (p && p.imageData && p.imageData.data) return { image: p.imageData.data, mime: p.imageData.mimeType || "image/png" };
    }
    if (cand && cand.content && cand.content.inlineData && cand.content.inlineData.data) {
      return { image: cand.content.inlineData.data, mime: cand.content.inlineData.mimeType || "image/png" };
    }
    const finish = cand && cand.finishReason ? cand.finishReason : (data && data.finishReason ? data.finishReason : "empty_response");
    const msg = safeErrText(data) || (cand && cand.finishMessage ? String(cand.finishMessage).slice(0, 220) : finish);
    attempts.push({ model, status: status || 200, message: msg });
    return null;
  }
  for (const model of IMAGE_MODELS) {
    for (const version of GOOGLE_API_BASES) {
      // بعض الموديلات/النسخ تقبل [IMAGE] فقط، وبعضها [TEXT, IMAGE].
      for (const modalities of [["IMAGE"], ["TEXT", "IMAGE"]]) {
        try {
          const gRes = await fetch(
            "https://generativelanguage.googleapis.com/" + version + "/models/" +
              encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
            {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: { responseModalities: modalities }
              })
            }
          );
          const data = await gRes.json().catch(() => ({}));
          if (!gRes.ok) {
            attempts.push({ model, status: gRes.status, message: safeErrText(data) || ("HTTP " + gRes.status) });
            continue;
          }
          const got = imageFromGoogleData(data, model, 200);
          if (got) { image = got.image; mime = got.mime; usedModel = model; break; }
        } catch (e) {
          attempts.push({ model, status: 0, message: "network_error" });
        }
      }
      if (image) break;
    }
    if (image) break;
  }
  // Imagen API الاحتياطي على نفس المفتاح إذا لم تتوفر نماذج Gemini المصورة.
  for (const model of (!image ? IMAGEN_MODELS : [])) {
    for (const version of GOOGLE_API_BASES) {
      try {
        const gRes = await fetch(
          "https://generativelanguage.googleapis.com/" + version + "/models/" +
            encodeURIComponent(model) + ":predict?key=" + encodeURIComponent(apiKey),
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
              instances: [{ prompt: prompt }],
              parameters: { numberOfImages: 1, outputOptions: { mimeType: "image/png" } }
            })
          }
        );
        const data = await gRes.json().catch(() => ({}));
        if (!gRes.ok) {
          attempts.push({ model, status: gRes.status, message: safeErrText(data) || ("HTTP " + gRes.status) });
          continue;
        }
        const pred = data && Array.isArray(data.predictions) ? data.predictions[0] : null;
        if (pred && pred.bytesBase64Encoded) { image = pred.bytesBase64Encoded; mime = "image/png"; usedModel = model; break; }
        attempts.push({ model, status: 200, message: "no_prediction" });
      } catch (e) { attempts.push({ model, status: 0, message: "network_error" }); }
    }
    if (image) break;
  }

  if (!image) {
    const detail = attempts.slice(-3).map(a => a.model + " " + (a.status || "network") + ": " + (a.message || "no_image")).join(" | ").slice(0, 650);
    res.status(502).json({ error: "image_failed", detail });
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
