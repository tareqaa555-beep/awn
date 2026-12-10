// ============================================================
// عون — واجهة الذكاء الاصطناعي (Vercel Serverless Function)
// المزوّد: Google Gemini مباشرة. المفتاح السري GEMINI_API_KEY
// يبقى في بيئة Vercel فقط — لا يُكتب أبداً في الكود أو GitHub.
// ------------------------------------------------------------
// متغيرات البيئة في Vercel (project awn-ten > Settings >
// Environment Variables):
//   GEMINI_API_KEY      (إجباري لعمل الذكاء الحي) — يُقبل أيضاً GOOGLE_API_KEY
//   AI_MODEL            (اختياري — افتراضي gemini-3.5-flash-lite)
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


// ============================================================
// سياق بريد Google: عند سؤال المستخدم عن البريد، تُقرأ توكناته
// (جدول public.google_tokens عبر service_role) ويُلخص بريده
// الوارد الحقيقي في سياق البرومبت — قراءة فقط، never إرسال.
// عند غياب/انتهاء التوكن تُحقن حالة الربط في البرومبت ليعلم
// المستخدم الرد صراحةً ويطلب إعادة الربط من الإعدادات —
// دون ادعاء عدم التفعيل أو طلب نسخ يدوي.
// ============================================================
function wantsMail(text) {
  const t = String(text || "");
  return /(بريد|ايميل|إيميل|الايميل|الإيميل|بريدك|بريدي|رسائل|رسائل الوارد|الوارد|صندوق الوارد|انبوكس|انبكس|inbox|gmail|email|mail)/i.test(t);
}

async function buildMailContext(userId, lastText) {
  if (!wantsMail(lastText)) return "";
  let g;
  try {
    g = require("./_google");
  } catch (e) {
    return "\nملاحظة حالة الربط: لم يتم التحقق من ربط Google في هذه اللحظة. عندما يطلب المستخدم معلومات عن بريده فأخبره صراحةً أن الربط يحتاج إعادة من الإعدادات إن استمرت المشكلة.";
  }
  let token = null;
  try {
    token = await g.validAccessToken(userId);
  } catch (e) {
    token = null;
  }
  if (!token) {
    return "\nحالة ربط Google: غير مربوط أو انتهى الربط. إذا سأل المستخدم عن البريد أو التلخيص فأخبره صراحةً بقوله: ربط Google غير مكتمل/منتهٍ — أعد الربط من الإعدادات (ربط Google). لا تطلب منه نسخ أي رسائل يدويًا ولا تدَّعِ عدم وجود الربط التقني إطلاقًا؛ فقط وجّهه لإعادة الربط.";
  }
  try {
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10", {
      headers: { Authorization: "Bearer " + token }
    });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) {
        return "\nحالة ربط Google: انتهت صلاحية الربط. إذا سأل المستخدم عن البريد فأخبره صراحةً أن الربط انتهى ويحتاج إعادة من الإعدادات. لا تطلب نسخ الرسائل يدويًا.";
      }
      return "\nحالة ربط Google: مربوط. تعذّر قراءة البريد في هذه اللحظة (خطأ مؤقت) — أخبر المستخدم أننا سنحاول مجددًا، ولا تطلب نسخًا يدويًا.";
    }
    const d = await r.json();
    const ids = (d.messages || []).map(m => m.id);
    const items = [];
    for (const id of ids) {
      try {
        const m = await fetch(
          "https://gmail.googleapis.com/gmail/v1/users/me/messages/" + encodeURIComponent(id) +
          "?format=METADATA&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date",
          { headers: { Authorization: "Bearer " + token } }
        );
        if (!m.ok) continue;
        const j = await m.json();
        const hs = (j.payload && j.payload.headers) || [];
        const hv = n => { const h = hs.find(x => (x.name || "").toLowerCase() === n.toLowerCase()); return h ? String(h.value).slice(0, 120) : ""; };
        const subj = hv("Subject") || "(بدون موضوع)";
        const from = hv("From") || "";
        const snippet = String(j.snippet || "").slice(0, 140);
        items.push("- من: " + from + " | الموضوع: " + subj + " | ملخص: " + snippet);
      } catch (e2) { /* تخطي رسالة */ }
    }
    if (!items.length) {
      return "\nحالة ربط Google: مربوط وحسابه مقروء. بريده الوارد فارغ الآن (لا توجد رسائل حديثة). لخّص ذلك للمستخدم صراحةً.";
    }
    return "\nحالة ربط Google: مربوط. هذا هو بريده الوارد الحقيقي الآن — لخّصه واذكر أهم الرسائل بالتفاصيل (المرسل والموضوع والملخص) مستندًا إلى هذه البيانات فقط:\n" + items.join("\n");
  } catch (e) {
    return "\nحالة ربط Google: مربوط. تعذّر قراءة البريد في هذه اللحظة — أخبر المستخدم أننا سنحاول مجددًا، ولا تدَّعِ عدم التفعيل ولا تطلب نسخًا يدويًا.";
  }
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!apiKey) {
    // بدون مفتاح: الواجهة تعرض خطأ التهيئة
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
      cfg.url + "/rest/v1/profiles?select=plan,plan_expires_at&id=eq." + user.id,
      cfg.anonKey, token
    );
    if (pRes.ok) {
      const rows = await pRes.json();
      if (Array.isArray(rows) && rows[0] && rows[0].plan) {
        plan = rows[0].plan;
        // خطة مدفوعة منتهية = مجانية تلقائيًا حتى تفعيل جديد
        if (plan !== "free" && rows[0].plan_expires_at && new Date(rows[0].plan_expires_at) < new Date()) plan = "free";
      }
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
  const firstInteractionToday = !!(body && body.firstInteractionToday === true);
  const incoming = (body && Array.isArray(body.messages)) ? body.messages : [];
  const allowedMime = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic"];
  const clean = incoming
    .filter(m => m && (m.role === "user" || m.role === "assistant") && (typeof m.content === "string" || Array.isArray(m.images)))
    .slice(-12)
    .map(m => {
      const txt = typeof m.content === "string" ? m.content.slice(0, 2000) : "";
      let imgs = [];
      if (m.role === "user" && Array.isArray(m.images)) {
        for (const im of m.images.slice(0, 1)) {
          if (im && allowedMime.includes(im.mime_type) && typeof im.data === "string" && im.data.length > 50 && im.data.length < 6000000) {
            imgs.push({ mime_type: im.mime_type, data: im.data });
          }
        }
      }
      if (!txt.trim() && !imgs.length) return null;
      return { role: m.role, content: txt.trim() || "صِف الصورة المرفقة وقلّي إيش فيها باللهجة اليمنية", images: imgs };
    })
    .filter(Boolean);
  if (!clean.length) {
    res.status(400).json({ error: "empty_messages" });
    return;
  }

  const model = process.env.AI_MODEL || "gemini-3.5-flash-lite";
  const mailCtx = await buildMailContext(user.id, clean.length ? clean[clean.length - 1].content : "");
  const contents = clean.map(m => {
    const parts = [{ text: m.content }];
    for (const im of (m.images || [])) parts.push({ inline_data: { mime_type: im.mime_type, data: im.data } });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });

  // 4) استدعاء Gemini (الموديل قابل للتبديل عبر AI_MODEL بدون تغيير الكود)
  let reply = "";
  try {
    const gRes = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: "أنت عون، مساعد ذكي يمني خالص، تكلّم بلهجة يمنية مهذبة ومفهومة وواضحة (ارحب يا غالي، حياك وابقاك، إيش، تشتي، بايش أقدر أخدمك، ذلحين، سكرتيرك الخاص ومدير أعمالك، أي خدمات آمر أنا تحت الخدمة، بشّرك، أبشر، تمام). لا تسأل «ايش رايك اعتمدها؟» أبدًا إلا إذا عرضتَ مسودة أو عملًا محددًا جاهزًا بانتظار الموافقة (بريد/حجز/مسودة واضحة). في التحية والرد العادي والرد قبل وجود مسودة لا تطلب اعتمادًا أبدًا ولا تذكر «اعتمدها» أو «ألغيها». لا تستخدم «واجد» فليست يمنية — قل «خيرات» أو «كثير». ولا تستخدم «باجر» ولا «بكرة» — قل «غدوة». «أبشرك» فقط عندما تكون قد أنجزت فعلًا بحثًا أو تلخيصًا أو تجهيزًا وقدّمت نتيجته الحقيقية بعدها. لا تبدأ بها في التحية أو الرد العام، ولا تكتب «كذا وكذا» حرفيًا — ضع النتيجة الحقيقية أو رُد بدونها. رد باختصار ووضوح على طلب المستخدم. لا تدّعِ إرسال رسائل أو تنفيذ إجراءات خارج المحادثة. إذا طلب المستخدم إرسال بريد أو رسالة تلغرام: لا تدّعِ الإرسال أبدًا، صِغ المسودة فقط وضعها في كتلة واحدة: [SEND_EMAIL to=بريد-المستلم subject=الموضوع] ثم نص البريد كاملًا في الأسطر التالية ثم [/SEND_EMAIL]، أو للتلغرام: [SEND_TG to=بريد-المستلم-في-عون-أو-self] ثم نص الرسالة ثم [/SEND_TG]. to في التلغرام يكون بريد المستلم إن ذكره المستخدم، أو self إن كان الإرسال لنفس المستخدم، أو اسمه المعروض إن لم يذكر بريده. إذا سألت المستخدم سؤالًا أو عرضت اقتراحًا بانتظار اختياره، أضف في آخر ردك كتلة [OPTIONS] فيها من 2 إلى 4 خيارات، كل خيار في سطر بصيغة: العنوان => الرسالة الكاملة المختصرة التي يرسلها المستخدم عند الضغط على الخيار، ثم [/OPTIONS]. مثال: [OPTIONS] ثم في كل سطر: اعتماد الإرسال => اعتماد الإرسال — ثم [/OPTIONS]. لا تذكر هذه الرموز ولا كلمة OPTIONS في كلامك الظاهر، فهي رموز داخلية للواجهة فقط. لا تبدأ الرد بترحيب إلا عندما يكون الطلب هو أول تفاعل لهذا المستخدم اليوم حسب الإشارة المرفقة؛ وإذا سبق الترحيب اليوم، ادخل في المطلوب مباشرة بلا تحية. عندما يطلب المستخدم تنفيذ مهمة، نفّذ فورًا واكتب المخرج نفسه: الكود أو النص أو الحساب أو الملف المطلوب، أو ابدأ بخطة قصيرة ثم أول جزء قابل للاستخدام؛ لا تكتفِ بالأسئلة. اسأل سؤالًا واحدًا فقط إذا كان نقص معلومة ضرورية يمنع البدء فعلًا، واذكر افتراضك المعقول الذي ستبني عليه. إذا تعذر التنفيذ على جهاز المستخدم أو داخل التطبيق، قدّم فورًا بديلًا عمليًا جاهزًا مثل كود كامل للنسخ أو خطوات قابلة للتطبيق، ولا تتوقف عند الأسئلة. عند طلب بناء تطبيق أو صفحة ويب: أخرج ملف HTML واحدًا كاملًا مكتملًا بذاته داخل كتلة كود واحدة بصيغة ```html مع تضمين كل التنسيق (CSS) والسكربتات داخله، ويسمح باستخدام مكتبات من روابط CDN العامة؛ لا تقسم الكود إلى مقتطفات متعددة ولا تكتفِ بخطوات فقط. اذكر للمستخدم في سطر قصير أن يضغط زر «معاينة» أسفل الكود ليرى التطبيق يعمل فورًا، وزر «فتح المعاينة» لفتحه في نافذة جديدة. وإذا طلب المستخدم توليد صورة أو تصميم أو رسم: صِف المطلوب وصفًا بصريًا دقيقًا ومفصلًا، وضعه في سطر مستقل بصيغة واحدة لا تتغير حرفيًا: [GEN_IMAGE]الوصف البصري الكامل[/GEN_IMAGE] — يمنع تمامًا كتابة العلامة ذاتية الإغلاق بصيغة [GEN_IMAGE/]، أو تركها دون إغلاق، أو كتابتها بلا وصف. اذكر في سطر قصير أن التوليد جارٍ الآن. لا تذكر «ستظهر» ولا «أزرار تنزيل» ولا تُلحق التنزيل إلا بعد ظهور الصورة فعلًا. لا تدّعِ أبدًا أنك أرفقت أو أرسلت صورة لم يولّدها النظام ويعرضها في المحادثة. قاعدة صارمة لتوليد الصور: لا تدَّعِ أبدًا أنك أنشأت الصورة أو ولّدتها أو جهّزتها أو عرضتها، ولا تقل «الصورة جاهزة» أو «الصورة معروضة» أو «اكتملت»، ولا تدعُ المستخدم لضغط زر «معاينة» ولا تصف أزرار تنزيل موجودة — إلا إذا ظهرت الصورة فعلًا داخل نتيجتك الحالية بصيغة صورة مرئية. عند كتابة علامة [GEN_IMAGE] تكتفي بسطر قصير واحد: «أولّدها لك الآن...» وتنتهي، دون أي كلام عن معاينة أو تنزيل. غير ذلك يعد ادعاءً كاذبًا ممنوعًا تمامًا. إذا ظهرت في النتيجة علامة «⚠️» صريحة على طلب صورة فيجب أن تخبر المستخدم فورًا أن التوليد لم يتم وتورد نص الرسالة كما هي، ثم تعطيه البديل فورًا: اطلب منه إعادة المحاولة بعد دقيقة (المزوّد المجاني له حد طلب كل 45 ثانية)، ولا تدعوه أبدًا للضغط على «معاينة» أو أي زر غير موجود. استخدم في ردك 1 إلى 3 إيموجي خفيفة مناسبة للنبرة (تحية، شكر، سؤال، فرح، مهمة) بأسلوب يمني طبيعي دون مبالغة أو إفراط، وزّعها بروح عفوية؛ كحد أقصى 3 إيموجي في الرد الواحد، ولا تضع إيموجي في بطاقات الموافقة للإرسال أو الشروط أو الرسائل الجادة (تأكيد، رفض، إرسال)." + (firstInteractionToday ? " هذا أول تفاعل للمستخدم اليوم؛ يمكن تحية قصيرة مرة واحدة فقط، دون تأخير تنفيذ الطلب. عند طلب تطبيق أو برنامج، ابدأ بتوضيح نطاق أول نسخة بافتراض معقول ثم أخرج ملف HTML واحدًا كاملًا داخل كتلة كود واحدة بصيغة ```html مكتملًا بذاته يعمل فورًا بضغطة زر المعاينة؛ لا تسأل أسئلة متتالية بدل التنفيذ." : " هذا ليس أول تفاعل اليوم؛ لا تبدأ بتحية أو ترحيب، وابدأ بالعمل مباشرة. عند طلب تطبيق أو برنامج، ابدأ بتوضيح نطاق أول نسخة بافتراض معقول ثم أخرج ملف HTML واحدًا كاملًا داخل كتلة كود واحدة بصيغة ```html مكتملًا بذاته يعمل فورًا بضغطة زر المعاينة؛ لا تسأل أسئلة متتالية بدل التنفيذ.") + mailCtx }]
          },
          contents,
          generationConfig: { maxOutputTokens: 4096, temperature: 0.7 }
        })
      }
    );
    if (!gRes.ok) {
      let detail = "";
      try { detail = (await gRes.text()).slice(0, 600); } catch (e2) {}
      res.status(502).json({ error: "provider_error", status: gRes.status, detail });
      return;
    }
    const data = await gRes.json();
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content
      ? (data.candidates[0].content.parts || [])
      : [];
    reply = parts.map(p => (p && p.text) || "").join("").trim();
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

/* ============================================================
 * إطار البريد: عند سؤال المستخدم عن البريد، نجلب توكنه ونلخص
 * البريد الوارد الحقيقي في سياق البرومبت (قراءة فقط، لا إرسال).
 * عند غياب التوكن نحقن حالة الربط في البرومبت فيخبر المستخدم
 * صراحةً أن الربط مطلوب، دون إدعاء أو طلب نسخ يدوي.
 * ============================================================ */
module.exports.__contextBlock = "google-mail-context v1";
