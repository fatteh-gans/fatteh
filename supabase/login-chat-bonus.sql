-- FattsXion AI: one-time +10 chat quota bonus for authenticated accounts.
-- Run once in Supabase Dashboard > SQL Editor.

create table if not exists public.login_chat_bonuses (
  user_id uuid primary key references auth.users(id) on delete cascade,
  bonus_total integer not null default 10 check (bonus_total = 10),
  bonus_used integer not null default 0 check (bonus_used >= 0 and bonus_used <= bonus_total),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.login_chat_bonuses enable row level security;
revoke all on public.login_chat_bonuses from anon, authenticated;
grant all on public.login_chat_bonuses to service_role;

create or replace function public.ensure_login_chat_bonus(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total integer;
  v_used integer;
begin
  if p_user_id is null then
    raise exception 'Invalid user ID';
  end if;

  insert into public.login_chat_bonuses (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select bonus_total, bonus_used
    into v_total, v_used
  from public.login_chat_bonuses
  where user_id = p_user_id;

  return jsonb_build_object(
    'bonus_total', v_total,
    'bonus_used', v_used,
    'remaining', greatest(0, v_total - v_used)
  );
end;
$$;

create or replace function public.consume_login_chat_bonus(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total integer;
  v_used integer;
begin
  update public.login_chat_bonuses
  set bonus_used = bonus_used + 1,
      updated_at = now()
  where user_id = p_user_id
    and bonus_used < bonus_total
  returning bonus_total, bonus_used
    into v_total, v_used;

  if not found then
    return jsonb_build_object('allowed', false, 'remaining', 0);
  end if;

  return jsonb_build_object(
    'allowed', true,
    'bonus_total', v_total,
    'bonus_used', v_used,
    'remaining', greatest(0, v_total - v_used)
  );
end;
$$;

create or replace function public.release_login_chat_bonus(p_user_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.login_chat_bonuses
  set bonus_used = greatest(0, bonus_used - 1),
      updated_at = now()
  where user_id = p_user_id;
$$;

revoke all on function public.ensure_login_chat_bonus(uuid) from public, anon, authenticated;
revoke all on function public.consume_login_chat_bonus(uuid) from public, anon, authenticated;
revoke all on function public.release_login_chat_bonus(uuid) from public, anon, authenticated;
grant execute on function public.ensure_login_chat_bonus(uuid) to service_role;
grant execute on function public.consume_login_chat_bonus(uuid) to service_role;
grant execute on function public.release_login_chat_bonus(uuid) to service_role;
