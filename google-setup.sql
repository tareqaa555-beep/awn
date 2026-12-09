-- ============================================================
-- عون — جدول توكنات Google (Gmail + Calendar)
-- يُشغَّل مرة في Supabase > SQL Editor > Run
-- التوكنات تُقرأ/تُكتب من الخادم فقط عبر service_role —
-- لا تُمنح anon أو authenticated أي سياسات هنا.
-- ============================================================

create table if not exists public.google_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  access_token text not null,
  refresh_token text,
  scope text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- تفعيل RLS بدون سياسات = الوصول فقط عبر service_role (الخادم)
alter table public.google_tokens enable row level security;

-- تعليق توثيقي
comment on table public.google_tokens is 'توكنات Google OAuth للمستخدمين — يقرأها الخادم فقط (service_role). لا توجد سياسات لـ anon/authenticated.';

-- منح service_role: التوكنات تُقرأ وتُكتب من الخادم فقط
grant all on public.google_tokens to service_role;
