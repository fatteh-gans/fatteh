-- Jalankan sekali di Supabase SQL Editor untuk mengaktifkan daftar nama pengguna FattsXion.
create table if not exists public.site_user_names (
  id uuid primary key default gen_random_uuid(),
  visitor_id text not null unique check (char_length(visitor_id) between 5 and 100),
  nickname varchar(24) not null check (char_length(nickname) between 2 and 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists site_user_names_created_at_idx
  on public.site_user_names (created_at desc);

alter table public.site_user_names enable row level security;

revoke all on table public.site_user_names from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update on table public.site_user_names to service_role;
