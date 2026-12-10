// ============================================================
// عون — محلّل علامات الرد الداخلية (وحدة داخلية مشتركة، ليست مسارًا)
// يطابق بدقة محتوى awnParseSendBlocks في التطبيق (index.html) بحيث
// لا تظهر أي علامة خام ([OPTIONS] / [SEND_EMAIL] / [SEND_TG] /
// [GEN_IMAGE]) في رسائل تلغرام/واتساب أبدًا.
// ============================================================

function genDesc(preTxt) {
  var lines = String(preTxt || "").split(/\n+/).map(function (x) { return x.trim(); }).filter(function (x) { return x && x.indexOf("GEN_IMAGE") < 0; });
  var d = lines.length ? lines[lines.length - 1] : "";
  if (d.length > 400) d = d.slice(-400);
  return d;
}

// نص الرد الخام → { clean, drafts:[{channel,to,subject,body}], opts:[{label,msg}], gen:[desc] }
function parseMarkers(rawText) {
  var t = String(rawText || "");
  var drafts = [];
  var opts = [];
  var gen = [];
  function grab(tag, channel) {
    var re = new RegExp("\\[" + tag + "([^\\]]*)\\]([\\s\\S]*?)\\[\\/" + tag + "\\]", "g");
    var m;
    while ((m = re.exec(t))) {
      var head = m[1] || "", body = (m[2] || "").trim();
      var toM = head.match(/to=(\S+)/); var to = toM ? toM[1] : "";
      var subM = head.match(/subject=(.*)$/); var subject = subM ? subM[1].trim() : "";
      if (body || to) drafts.push({ channel: channel, to: to, subject: subject, body: body });
    }
    t = t.replace(re, "");
  }
  grab("SEND_EMAIL", "email");
  grab("SEND_TG", "telegram");
  // GEN_IMAGE: ثلاثة أشكال — مع علامة إغلاق، مفتوحة بلا إغلاق، ذاتية الإغلاق/عارية (لا تدع صفحة تظهر نصًا خامًا)
  var gm;
  var giPair = /\[GEN_IMAGE\]([\s\S]*?)\[\/GEN_IMAGE\]/g;
  while ((gm = giPair.exec(t))) { var gd = (gm[1] || "").trim(); if (gd) gen.push(gd); }
  t = t.replace(giPair, "");
  var giOpen = /\[GEN_IMAGE\]([\s\S]*?)(?=\n\n|$)/g;
  while ((gm = giOpen.exec(t))) { var gd2 = (gm[1] || "").trim(); gen.push(gd2 ? gd2 : genDesc(t.slice(0, gm.index))); }
  t = t.replace(giOpen, "");
  var giBare = /\[GEN_IMAGE\s*\/?\]/g;
  while ((gm = giBare.exec(t))) { gen.push(genDesc(t.slice(0, gm.index))); }
  t = t.replace(giBare, "");
  // OPTIONS: أول كتلة فقط، حتى 4 خيارات، كل سطر «العنوان => الرسالة»
  var optRe = /\[OPTIONS\]([\s\S]*?)\[\/OPTIONS\]/;
  var om = t.match(optRe);
  if (om) {
    String(om[1]).split("\n").forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var parts = line.split("=>");
      if (parts.length < 2) return;
      var label = parts[0].trim();
      var msg = parts.slice(1).join("=>").trim();
      if (label && msg && opts.length < 4) opts.push({ label: label, msg: msg });
    });
    t = t.replace(optRe, "");
  }
  // تنظيف أخير — أي بقايا علامات لا تظهر للمستخدم
  var clean = t
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\[\/?GEN_IMAGE[^\]]*\]/g, "")
    .replace(/\[\/?OPTIONS\]/g, "")
    .replace(/\[\/?SEND_(EMAIL|TG)[^\]]*\]/g, "")
    .trim();
  return { clean: clean, drafts: drafts, opts: opts, gen: gen };
}

// استخراج كتل HTML الكاملة من الرد (موسومة ```html أو صفحة كاملة بلا وسم) — الأطول أولًا
function extractHtml(text) {
  var blocks = [];
  var m;
  var re = /```html\s*([\s\S]*?)```/gi;
  while ((m = re.exec(String(text || "")))) { var h = (m[1] || "").trim(); if (h && h.length > 20) blocks.push(h); }
  if (!blocks.length) {
    var re2 = /```\s*([\s\S]*?)```/g;
    while ((m = re2.exec(String(text || "")))) {
      var h2 = (m[1] || "").trim();
      if (/^<!doctype\s+html|^<html[\s>]/i.test(h2)) blocks.push(h2);
    }
  }
  blocks.sort(function (a, b) { return b.length - a.length; });
  return blocks;
}

// بعد نجاح حفظ المعاينة: نستبدل الكود الطويل في النص الظاهر بملاحظة قصيرة
function hideHtmlBlocks(text) {
  var note = "الكود كامل في المعاينة أدناه ⬇";
  var out = String(text || "").replace(/```html[\s\S]*?```/gi, note);
  out = out.replace(/```\s*([\s\S]*?)```/g, function (whole, inner) {
    return /^\s*(<!doctype\s+html|<html[\s>])/i.test(String(inner || "")) ? note : whole;
  });
  return out;
}

module.exports = { parseMarkers: parseMarkers, extractHtml: extractHtml, hideHtmlBlocks: hideHtmlBlocks };
