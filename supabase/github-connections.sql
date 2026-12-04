-- FattsXion: koneksi GitHub per pengguna.
-- Jalankan sekali di Supabase SQL Editor.
create table if not exists public.github_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_user_id text not null,
  github_login text not null,
  encrypted_token text not null,
  scopes text[] not null default '{}',
  connected_at timestamptz not null default now()
);

alter table public.github_connections enable row level security;

-- Tidak ada policy untuk anon/authenticated. Hanya backend dengan service role
-- yang dapat membaca atau mengubah token terenkripsi.
revoke all on public.github_connections from anon, authenticated;
grant all on public.github_connections to service_role;

create table if not exists public.github_oauth_states (
  nonce text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);

alter table public.github_oauth_states enable row level security;
revoke all on public.github_oauth_states from anon, authenticated;
grant all on public.github_oauth_states to service_role;
