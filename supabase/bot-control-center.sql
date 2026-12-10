-- DarkSoul AI Telegram Control Center
-- Jalankan sekali di Supabase Dashboard > SQL Editor.

create table if not exists public.bot_control_settings (
  id integer primary key default 1 check (id = 1),
  ai_enabled boolean not null default true,
  ai_mode text not null default 'santai' check (ai_mode in ('santai','formal','guru','cuek')),
  ai_persona text not null default '',
  gemini_model text not null default '',
  maintenance_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.bot_control_settings (id)
values (1)
on conflict (id) do nothing;

create table if not exists public.site_announcements (
  id integer primary key,
  message text not null default '',
  active boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.site_announcements (id, message, active)
values (1, '', false)
on conflict (id) do nothing;

alter table public.bot_control_settings enable row level security;
alter table public.site_announcements enable row level security;

revoke all on public.bot_control_settings from anon, authenticated;
revoke all on public.site_announcements from anon, authenticated;
grant all on public.bot_control_settings to service_role;
grant all on public.site_announcements to service_role;
