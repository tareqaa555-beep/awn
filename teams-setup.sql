-- عون — جداول المراسلات والفرق (شغّل مرة في Supabase SQL Editor)
create table if not exists public.dms (
  id uuid primary key default gen_random_uuid(),
  from_id uuid references public.profiles(id) on delete cascade,
  to_id uuid references public.profiles(id) on delete cascade,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid references public.teams(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  role text not null default 'member',
  unique(team_id, user_id)
);
create table if not exists public.team_tasks (
  id uuid primary key default gen_random_uuid(),
  team_id uuid references public.teams(id) on delete cascade,
  title text not null,
  done boolean not null default false,
  assignee_id uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
-- RLS on but no direct client policies: all access via api/team.js (service_role after JWT verify)
alter table public.dms enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_tasks enable row level security;

-- منح service_role: api/team.js يقرأ ويكتب عبر service_role فقط بعد التحقق من JWT
grant all on public.dms, public.teams, public.team_members, public.team_tasks to service_role;
