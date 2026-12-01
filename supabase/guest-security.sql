-- FattsXion AI guest protection
-- Run once in Supabase Dashboard > SQL Editor.
-- Guest quota identity is derived by the Vercel backend from the connecting IP
-- using a server-side HMAC. This table adds an atomic per-IP request limiter.

create table if not exists public.guest_rate_limits (
  ip_hash text primary key check (ip_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists guest_rate_limits_updated_at_idx
  on public.guest_rate_limits (updated_at);

alter table public.guest_rate_limits enable row level security;
revoke all on public.guest_rate_limits from anon, authenticated;
grant all on public.guest_rate_limits to service_role;

create or replace function public.consume_guest_rate_limit(p_ip_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_started timestamptz;
  v_count integer;
  v_retry integer;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid guest rate-limit key';
  end if;

  insert into public.guest_rate_limits (
    ip_hash, window_started_at, request_count, updated_at
  )
  values (p_ip_hash, v_now, 1, v_now)
  on conflict (ip_hash) do update
  set
    window_started_at = case
      when public.guest_rate_limits.window_started_at <= v_now - interval '1 minute'
        then v_now
      else public.guest_rate_limits.window_started_at
    end,
    request_count = case
      when public.guest_rate_limits.window_started_at <= v_now - interval '1 minute'
        then 1
      else public.guest_rate_limits.request_count + 1
    end,
    updated_at = v_now
  returning window_started_at, request_count
  into v_started, v_count;

  v_retry := greatest(
    1,
    ceil(60 - extract(epoch from (v_now - v_started)))::integer
  );

  return jsonb_build_object(
    'allowed', v_count <= 30,
    'remaining', greatest(0, 30 - v_count),
    'retry_after_seconds', v_retry
  );
end;
$$;

revoke all on function public.consume_guest_rate_limit(text) from public, anon, authenticated;
grant execute on function public.consume_guest_rate_limit(text) to service_role;
