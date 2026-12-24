-- DarkSoul SSH credentials. Run once in Supabase SQL Editor.
create table if not exists public.ssh_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  host text not null,
  port integer not null default 22 check (port between 1 and 65535),
  username text not null,
  encrypted_auth text not null,
  host_key_fingerprint text not null,
  updated_at timestamptz not null default now()
);

alter table public.ssh_connections enable row level security;
revoke all on public.ssh_connections from anon, authenticated;
-- Access is exclusively through the server-side Supabase secret key.
