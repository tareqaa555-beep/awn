// ============================================================
// عون — توليد الصور والتصاميم (Vercel Serverless Function)
// المزوّدان (بالترتيب):
//   1) Pollinations (مجاني، بلا مفتاح/فوترة) — الأساسي، لأن
//      نماذج توليد الصور في Google ترجع 404 لهذا المفتاح.
//   2) Google Gemini/Imagen (نفس مفتاح GEMINI_API_KEY في
//      بيئة Vercel — لا يُكتب أبدًا في الكود أو GitHub).
// POST {prompt} + Bearer <Supabase JWT>  →  {image, mime, model}
// سلسلة احتياطية للنماذج لأن الأسماء والتوفر قد تختلف بحسب
// المفتاح؛ أخطاء نموذج واحد لا توقف الرحلة.
// Google endpoint versions: v1beta and v1
// ============================================================

// حد الصور اليومي منفصل عن حد الرسائل (subscriptions-setup.sql)
const FREE_LIMIT = 3;
const PRO_LIMIT = 20;
const TEAM_LIMIT = 100;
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

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function randomSeed() {
  return String(Math.floor(100000 + Math.random() * 900000));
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

// Pollinations: مزود مجاني بلا مفتاح. النجاح → {image, mime}.
// إرجاعه {error} مع السبب عند الفشل. يدعم إعادة محاولة واحدة
// عند حد الاستخدام المجاني (402) بعد الانتظار المقترح.
async function tryPollinations(prompt, attempts, deadline) {
  for (let round = 0; round < 4; round++) {
    const now = Date.now();
    if (deadline && now > deadline - 5000) {
      attempts.push({ model: "pollinations", status: 0, message: "budget_exhausted" });
      break;
    }
    const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(prompt) +
      "?width=1024&height=1024&seed=" + randomSeed() + "&nologo=true&enhance=false";
    try {
      const ctrl = new AbortController();
      const fetchMs = Math.min(40000, Math.max(8000, (deadline ? deadline - Date.now() : 40000) - 3000));
      const timer = setTimeout(() => ctrl.abort(), fetchMs);
      let pRes;
      try {
        pRes = await fetch(url, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      const ctype = (pRes.headers.get("content-type") || "").toLowerCase();
      if (pRes.ok && ctype.indexOf("image/") !== -1) {
        const buf = Buffer.from(await pRes.arrayBuffer());
        if (buf.length > 1024) {
          return { image: buf.toString("base64"), mime: ctype.split(";")[0].trim() || "image/jpeg" };
        }
        attempts.push({ model: "pollinations", status: pRes.status, message: "oversmall_response" });
      } else {
        let msg = "HTTP " + pRes.status;
        try {
          const txt = (await pRes.text()).slice(0, 220);
          if (txt) msg = txt;
        } catch (e) { /* بلا تفاصيل */ }
        attempts.push({ model: "pollinations", status: pRes.status, message: msg.slice(0, 220) });
        if ((pRes.status === 402 || pRes.status === 429) && round < 3) {
          let waitSec = 46;
          const m = /Retry after (\d+)s/i.exec(msg);
          if (m && parseInt(m[1], 10) > 0) waitSec = Math.min(parseInt(m[1], 10) + 1, 60);
          const remainSec = deadline ? Math.floor((deadline - Date.now()) / 1000) - 4 : waitSec;
          if (remainSec <= 4) break;
          await sleep(Math.min(waitSec, Math.max(5, remainSec)) * 1000);
          continue;
        }
        if (round < 3) await sleep(3000);
      }
    } catch (e) {
      attempts.push({ model: "pollinations", status: 0, message: "network_error" });
      if (round < 3) await sleep(2000);
    }
  }
  return null;
}

// ---- عرض صفحة معاينة HTML مولّدة (public — معرّف عشوائي لا يُخمَّن) ----
// GET /api/ai-image?preview=<uuid> أو https://awn-ten.vercel.app/preview/<id>
// (عبر rewrite في vercel.json) — مدمجة هنا لأن الخطة تسمح بـ12 دالة فقط.
async function servePreview(req, res) {
  const q = req.query || {};
  const id = String(q.preview || "").trim();
  if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)) {
    res.status(400).json({ error: "bad_id" });
    return;
  }
  const sbUrl = supaConfig().url;
  const svc = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!sbUrl || !svc) { res.status(503).json({ error: "not_configured" }); return; }
  const headers = { apikey: svc, "Content-Type": "application/json" };
  if (/^eyJ/.test(svc)) headers.Authorization = "Bearer " + svc;
  let r;
  try {
    r = await fetch(sbUrl + "/rest/v1/preview_pages?select=id,html&id=eq." + encodeURIComponent(id) + "&limit=1", { method: "GET", headers: headers });
  } catch (e) { res.status(502).json({ error: "preview_db_error" }); return; }
  if (!r.ok) {
    let code = "";
    try { const d = await r.json(); code = d && d.code ? String(d.code) : ""; } catch (e) {}
    if (r.status === 404 && (code === "42P01" || code === "PGRST205")) { res.status(503).json({ error: "preview_not_configured" }); return; }
    if (r.status === 401) { res.status(503).json({ error: "preview_not_configured" }); return; }
    res.status(502).json({ error: "preview_db_error" });
    return;
  }
  let rows = [];
  try { rows = await r.json(); } catch (e) {}
  if (!Array.isArray(rows) || !rows.length || !rows[0].html) { res.status(404).json({ error: "not_found" }); return; }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: https:; media-src data: https:; font-src data: https:; connect-src https:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (q.dl === "1" || q.dl === "true") res.setHeader("Content-Disposition", "attachment; filename=\"awn-preview.html\"");
  res.status(200).send(String(rows[0].html));
}

module.exports = async (req, res) => {
  // صفحة معاينة عامة (GET فقط، معرّف uuid لا يُخمَّن) — قبل أي فحص تسجيل دخول
  if (req.method === "GET" && req.query && req.query.preview) {
    await servePreview(req, res);
    return;
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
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

  // 3) خطة المستخدم + استهلاك الصور اليوم (عداد منفصل عن الرسائل)
  const today = new Date().toISOString().slice(0, 10);
  let plan = "free";
  let used = 0;
  try {
    const pRes = await supaFetch(
      cfg.url + "/rest/v1/profiles?select=plan,plan_expires_at&id=eq." + user.id,
      cfg.anonKey, token
    );
    if (pRes.ok) {
      const rows = await pRes.json();
      if (Array.isArray(rows) && rows[0] && rows[0].plan) {
        plan = rows[0].plan;
        if (plan !== "free" && rows[0].plan_expires_at && new Date(rows[0].plan_expires_at) < new Date()) plan = "free";
      }
    }
    const uRes2 = await supaFetch(
      cfg.url + "/rest/v1/ai_usage?select=images&user_id=eq." + user.id + "&usage_date=eq." + today,
      cfg.anonKey, token,
      { headers: { "Accept": "application/vnd.pgrst.object+json" } }
    );
    if (uRes2.ok) {
      const row = await uRes2.json();
      if (row && typeof row.images === "number") used = row.images;
    }
  } catch (e) { /* نتابع بالحدود الافتراضية */ }

  const limit = plan === "pro" ? PRO_LIMIT : (plan === "team" ? TEAM_LIMIT : FREE_LIMIT);
  if (used >= limit) {
    res.status(429).json({ error: "limit_reached", plan, limit });
    return;
  }

  // 4) التوليد: Pollinations أولًا (أسسر وموثوق لهذا المفتاح)، ثم سلسلة Gemini.
  let image = null, mime = "", usedModel = "";
  const attempts = [];

  const genDeadline = Date.now() + 100000; // ميزانية Pollinations داخل maxDuration 120
  const pGot = await tryPollinations(prompt, attempts, genDeadline);
  if (pGot) { image = pGot.image; mime = pGot.mime; usedModel = "pollinations"; }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!image && apiKey) {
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
  }

  if (!image) {
    // detail يعرض آخر خطأ لكل مزوّد مع Pollinations أولًا دائمًا (لا يُخفى سببه)
    const lastByModel = {};
    const order = [];
    for (const a of attempts) {
      if (!lastByModel[a.model]) order.push(a.model);
      lastByModel[a.model] = a;
    }
    order.sort((x, y) => (x === "pollinations" ? -1 : (y === "pollinations" ? 1 : order.indexOf(x) - order.indexOf(y))));
    const detail = order.map(mo => { const a = lastByModel[mo]; return mo + " " + (a.status || "network") + ": " + (a.message || "no_image"); }).join(" | ").slice(0, 650);
    res.status(502).json({ error: "image_failed", detail });
    return;
  }

  // 5) تسجيل الاستهلاك (صف اليوم)
  try {
    const upRes = await supaFetch(
      cfg.url + "/rest/v1/ai_usage?user_id=eq." + user.id + "&usage_date=eq." + today,
      cfg.anonKey, token,
      { method: "PATCH", body: JSON.stringify({ images: used + 1, provider: usedModel }) }
    );
    if (!upRes.ok || used === 0) {
      await supaFetch(
        cfg.url + "/rest/v1/ai_usage?select=id",
        cfg.anonKey, token,
        {
          method: "POST",
          headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ user_id: user.id, usage_date: today, messages: 0, images: used + 1, provider: usedModel })
        }
      );
    }
  } catch (e) { /* لا نوقف الرد بسبب خطأ تسجيل */ }

  res.status(200).json({ image, mime, model: usedModel });
};
