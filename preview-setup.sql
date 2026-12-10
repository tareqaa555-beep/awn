-- ============================================================
-- عون — صفحات المعاينة + بطاقات أزرار البوت (تلغرام/واتساب)
-- شغّل مرة واحدة في Supabase > SQL Editor > Run
-- (https://supabase.com/dashboard/project/znungokofyziilkjzwos/sql/new)
--
-- preview_pages: الكود المولّد المحفوظ لعرضه برابط
--   https://awn-ten.vercel.app/preview/<id>  (api/preview.js)
-- bot_cards: خيارات قابلة للضغط + مسودات الإرسال المعلقة
--   بانتظار موافقة المستخدم (أزرار تلغرام) — لا إرسال أبدًا
--   بدون ضغطة «اعتماد وإرسال».
-- الكتابة/القراءة من الخادم فقط عبر service_role — لا سياسات
-- لـ anon/authenticated، الخدمة لا تعمل بدون هذه الجداول.
-- ============================================================

create table if not exists public.preview_pages (
  id uuid primary key default gen_random_uuid(),
  html text not null,
  user_id uuid references public.profiles(id) on delete set null,
  source text,
  created_at timestamptz not null default now()
);

create table if not exists public.bot_cards (
  id uuid primary key default gen_random_uuid(),
  chat_id text not null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists bot_cards_chat_idx on public.bot_cards (chat_id, created_at);

-- RLS: الوصول فقط عبر service_role من الخادم (api/telegram-webhook.js و api/preview.js)
alter table public.preview_pages enable row level security;
alter table public.bot_cards enable row level security;

grant all on public.preview_pages to service_role;
grant all on public.bot_cards to service_role;
