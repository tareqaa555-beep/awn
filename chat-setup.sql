-- عون — حفظ محادثة عون في Supabase (اختياري، شغّل مرة في Supabase SQL Editor)
-- الجداول موجودة في schema.sql أصلًا؛ هذا الملف يضمن وجودها ومنح الصلاحيات فقط (آمن لإعادة التشغيل)

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  title text,
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references public.conversations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  role text not null,                             -- user | assistant
  body text,
  created_at timestamptz not null default now()
);

create index if not exists messages_conv_idx on public.messages (conversation_id, created_at);

alter table public.conversations enable row level security;
alter table public.messages enable row level security;

drop policy if exists "conv own all" on public.conversations;
create policy "conv own all" on public.conversations
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "msg own all" on public.messages;
create policy "msg own all" on public.messages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- العميل (authenticated عبر anon key + JWT المستخدم) يقرأ/يكتب صفوفه فقط عبر RLS
grant select, insert, update, delete on public.conversations, public.messages to authenticated;
-- service_role من الخادم فقط (api/*)
grant all on public.conversations, public.messages to service_role;
