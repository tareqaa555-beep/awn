-- ============================================================
-- عون — لوحة الإدارة: عمود role في profiles (قراءة فقط)
-- الصق هذا الملف في Supabase > SQL Editor > Run
-- ============================================================

-- 1) أضِف عمود الدور (إن لم يكن موجودًا)
alter table public.profiles
  add column if not exists role text not null default 'user';

-- 2) اسمح لمفتاح service_role بالقراءة من جدول profiles
grant all on public.profiles to service_role;

-- 3) خطوة يدوية منك أنت (شغّلها بنفسك بعد هذا الملف لتصبح مسؤولًا):
-- update public.profiles set role = 'admin' where email = 'd713204288@gmail.com';
