-- عون — ربط تلغرام لكل مستخدم (شغّل مرة في Supabase SQL Editor)
-- كود ربط قصير من التطبيق ← المستخدم يرسله للبوت (/start awn_<code>) ← يُربط chat_id بحسابه

create table if not exists public.telegram_links (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  user_id uuid references public.profiles(id) on delete cascade,
  chat_id text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  linked_at timestamptz
);

create index if not exists telegram_links_chat_idx on public.telegram_links (chat_id);

-- RLS: الكتابة عبر service_role من الخادم فقط (api/telegram-link.js و api/telegram-webhook.js)، والمستخدم يقرأ صفوفه فقط
alter table public.telegram_links enable row level security;

drop policy if exists "telegram_links own read" on public.telegram_links;
create policy "telegram_links own read" on public.telegram_links
  for select using (auth.uid() = user_id);

-- منح صريح لدور service_role — الكتابة/القراءة من الخادم فقط (api/telegram-link.js و api/telegram-webhook.js)
-- بدون هذا يظهر 42501: permission denied for table (افتراضيات المشاريع الحديثة قد لا تشمل service_role)
grant all on public.telegram_links to service_role;
-- القراءة من العميل تظل مقيدة بـ RLS (صفوف المستخدم نفسه فقط)
grant select on public.telegram_links to authenticated;
