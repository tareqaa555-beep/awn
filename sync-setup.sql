-- عون — جداول المزامنة الجديدة (اختياري، شغّل مرة في Supabase SQL Editor)
create table if not exists public.drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  type text not null default 'email',
  title text, body text, status text default 'بانتظار موافقة',
  created_at timestamptz not null default now()
);
create table if not exists public.subscription_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  plan text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);
alter table public.drafts enable row level security;
alter table public.subscription_requests enable row level security;
drop policy if exists "drafts own all" on public.drafts;
create policy "drafts own all" on public.drafts for all using (auth.uid()=user_id) with check (auth.uid()=user_id);
drop policy if exists "subreq own read" on public.subscription_requests;
create policy "subreq own read" on public.subscription_requests for select using (auth.uid()=user_id);
drop policy if exists "subreq own insert" on public.subscription_requests;
create policy "subreq own insert" on public.subscription_requests for insert with check (true);

-- منح service_role: الوصول من الخادم فقط
grant all on public.drafts, public.subscription_requests to service_role;
