-- DarkSoul website announcement panel
-- Jalankan sekali di Supabase Dashboard > SQL Editor.

create table if not exists public.site_announcements (
  id integer primary key check (id = 1),
  message text not null default '' check (char_length(message) <= 700),
  active boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.site_announcements enable row level security;
revoke all on public.site_announcements from anon, authenticated;
grant all on public.site_announcements to service_role;

insert into public.site_announcements (id, message, active)
values (1, '', false)
on conflict (id) do nothing;
