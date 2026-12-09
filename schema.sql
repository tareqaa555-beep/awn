-- ============================================================
-- عون (AWN) — Supabase Schema — المرحلة الثانية
-- الصق هذا الملف كاملاً في Supabase > SQL Editor > Run
-- ============================================================

-- ---------- 1) الجداول ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  avatar_url text,
  plan text not null default 'free',              -- free | pro | team
  plan_expires_at timestamptz,
  referral_code text unique,
  referred_by text,
  created_at timestamptz not null default now()
);

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid references public.profiles(id) on delete cascade,
  invitee_id uuid references public.profiles(id) on delete set null,
  invitee_email text,
  status text not null default 'pending',         -- pending | accepted
  reward_days int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  plan text not null default 'free',
  status text not null default 'active',          -- active | expired | canceled
  started_at timestamptz not null default now(),
  expires_at timestamptz
);

create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  usage_date date not null default current_date,
  messages int not null default 0,
  tokens int not null default 0,
  provider text,
  unique (user_id, usage_date)
);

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
  role text not null,                             -- user | assistant | system
  body text,
  created_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  title text not null,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  title text not null,
  due_at timestamptz,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------- 2) RLS: كل مستخدم يقرأ/يكتب صفوفه فقط ----------
alter table public.profiles enable row level security;
alter table public.referrals enable row level security;
alter table public.subscriptions enable row level security;
alter table public.ai_usage enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.tasks enable row level security;
alter table public.reminders enable row level security;

-- profiles: قراءة/تحديث صفّه فقط (الإنشاء يتم عبر الدالة أدناه باسم المستخدم نفسه)
drop policy if exists "profiles own read" on public.profiles;
create policy "profiles own read" on public.profiles
  for select using (auth.uid() = id);
drop policy if exists "profiles own update" on public.profiles;
create policy "profiles own update" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);
drop policy if exists "profiles own insert" on public.profiles;
create policy "profiles own insert" on public.profiles
  for insert with check (auth.uid() = id);

-- بقية الجداول: صفوف المستخدم نفسه فقط — لا إدخال مباشر في referrals
drop policy if exists "referrals own read" on public.referrals;
create policy "referrals own read" on public.referrals
  for select using (auth.uid() = inviter_id or auth.uid() = invitee_id);
-- ملاحظة: لا توجد سياسة insert/update على referrals — الكتابة عبر الدالة فقط

drop policy if exists "subs own read" on public.subscriptions;
create policy "subs own read" on public.subscriptions
  for select using (auth.uid() = user_id);

drop policy if exists "ai_usage own all" on public.ai_usage;
create policy "ai_usage own all" on public.ai_usage
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "conv own all" on public.conversations;
create policy "conv own all" on public.conversations
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "msg own all" on public.messages;
create policy "msg own all" on public.messages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "tasks own all" on public.tasks;
create policy "tasks own all" on public.tasks
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "rem own all" on public.reminders;
create policy "rem own all" on public.reminders
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---------- 3) دوال ----------
-- إنشاء الملف الشخصي عند أول تسجيل + كود إحالة فريد
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_code text;
begin
  v_code := 'AWN-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
  insert into public.profiles (id, email, display_name, referral_code, plan)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'display_name', split_part(coalesce(new.email,''), '@', 1)),
    v_code,
    'free'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- قبول دعوة: يمنع الإحالة الذاتية، ينشئ سجل referrals، ويمنح الداعي +1 يوم Pro
create or replace function public.accept_referral(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_inviter uuid;
  v_existing int;
begin
  if v_me is null then
    return json_build_object('ok', false, 'reason', 'not_logged_in');
  end if;

  select id into v_inviter
  from public.profiles
  where referral_code = p_code
  limit 1;

  if v_inviter is null then
    return json_build_object('ok', false, 'reason', 'invalid_code');
  end if;

  if v_inviter = v_me then
    return json_build_object('ok', false, 'reason', 'self_referral');
  end if;

  select count(*) into v_existing from public.referrals where invitee_id = v_me;
  if v_existing > 0 then
    return json_build_object('ok', false, 'reason', 'already_counted');
  end if;

  insert into public.referrals (inviter_id, invitee_id, invitee_email, status, reward_days)
  values (v_inviter, v_me, (select email from public.profiles where id = v_me), 'accepted', 1);

  update public.profiles
  set referred_by = p_code
  where id = v_me;

  -- مكافأة الداعي: +1 يوم Pro (من اليوم أو من انتهاء خطته الحالية إن كانت أبعد)
  update public.profiles
  set plan = 'pro',
      plan_expires_at = greatest(coalesce(plan_expires_at, now()), now()) + interval '1 day'
  where id = v_inviter;

  return json_build_object('ok', true, 'reward_days', 1);
end;
$$;

-- منح المستخدم صلاحية تنفيذ الدالة فقط (لا إدخال مباشر في referrals)
grant execute on function public.accept_referral(text) to anon, authenticated;

-- ---------- 4) تعليق ----------
-- مزوّد الذكاء الاصطناعي يُضاف في المرحلة التالية بعد عمل التسجيل:
-- المفتاح يبقى في Edge Function (سيرفر) فقط، ويُسجَّل الاستهلاك في ai_usage.

-- ---------- 5) منح service_role صريح — الكتابة/القراءة من الخادم (api/team.js، telegram، google) ----------
grant all on public.profiles, public.referrals, public.subscriptions, public.ai_usage, public.conversations, public.messages, public.tasks, public.reminders to service_role;
alter default privileges in schema public grant all on tables to service_role;
