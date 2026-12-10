-- ============================================================
-- عون — تفعيل نظام الاشتراكات والخطط المجانية
-- شغّل هذا الملف مرة واحدة في Supabase > SQL Editor > Run
-- آمن: كل الأمر if not exists — يمكن تشغيله أكثر من مرة
-- ============================================================

-- 1) عمود الصور في جدول الاستهلاك (حد منفصل عن الرسائل)
alter table public.ai_usage add column if not exists images int not null default 0;

-- 2) حدود الخطط اليومية (قابلة للتعديل من هنا)
create table if not exists public.plan_limits (
  plan text primary key,
  chat_limit int not null,
  images_limit int not null
);
insert into public.plan_limits (plan, chat_limit, images_limit) values
  ('free', 20, 3),
  ('pro', 200, 20),
  ('team', 1000, 100)
on conflict (plan) do update set chat_limit = excluded.chat_limit, images_limit = excluded.images_limit;
alter table public.plan_limits enable row level security;
drop policy if exists "plan_limits public read" on public.plan_limits;
create policy "plan_limits public read" on public.plan_limits for select using (true);

-- 3) طلبات الاشتراك: إنشاء الجدول إن غاب (كان في sync-setup.sql) + أعمدة المراجعة
create table if not exists public.subscription_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  plan text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);
alter table public.subscription_requests add column if not exists user_email text;
alter table public.subscription_requests add column if not exists note text;
alter table public.subscription_requests add column if not exists reviewed_at timestamptz;

-- RLS: المستخدم يقرأ طلباته فقط ويُدخل طلب باسم نفسه فقط
alter table public.subscription_requests enable row level security;
drop policy if exists "subreq own read" on public.subscription_requests;
create policy "subreq own read" on public.subscription_requests for select using (auth.uid() = user_id);
drop policy if exists "subreq own insert" on public.subscription_requests;
create policy "subreq own insert" on public.subscription_requests
  for insert with check (auth.uid() = user_id);

-- 4) تفعيل خطة لمستخدم (يُستدعى من لوحة الإدارة خادميًا فقط)
create or replace function public.activate_plan(p_user uuid, p_plan text, p_days int)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_exp timestamptz;
begin
  if p_user is null or p_plan not in ('free','pro','team') then
    return json_build_object('ok', false, 'reason', 'invalid_args');
  end if;
  if p_plan = 'free' then
    v_exp := null;
  else
    select greatest(coalesce(plan_expires_at, now()), now()) + make_interval(days => greatest(coalesce(p_days,30), 1))
      into v_exp from public.profiles where id = p_user;
    if v_exp is null then v_exp := now() + make_interval(days => greatest(coalesce(p_days,30), 1)); end if;
  end if;
  update public.profiles set plan = p_plan, plan_expires_at = v_exp where id = p_user;
  update public.subscriptions set status = 'expired' where user_id = p_user and status = 'active';
  insert into public.subscriptions (user_id, plan, status, started_at, expires_at)
  values (p_user, p_plan, 'active', now(), v_exp);
  return json_build_object('ok', true, 'plan', p_plan, 'expires_at', v_exp);
end;
$$;

-- 5) انتهاء الخطط: يرجّع المنتهي إلى المجانية (يُشغَّل يدويًا أو بجدولة)
create or replace function public.expire_plans()
returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  update public.subscriptions set status = 'expired'
   where status = 'active' and expires_at is not null and expires_at < now();
  update public.profiles set plan = 'free', plan_expires_at = null
   where plan in ('pro','team') and plan_expires_at is not null and plan_expires_at < now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

grant execute on function public.activate_plan(uuid, text, int) to service_role;
grant execute on function public.expire_plans() to service_role;
grant all on public.plan_limits to service_role;
