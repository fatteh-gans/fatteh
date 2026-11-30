-- FattsXion Hub Customer Service
-- Jalankan seluruh SQL ini di Supabase Dashboard > SQL Editor > New query.

create table if not exists public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  visitor_name text not null default 'Pengunjung',
  visitor_token_hash text not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  last_sender text not null default 'visitor' check (last_sender in ('visitor', 'owner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  sender text not null check (sender in ('visitor', 'owner')),
  message text not null check (char_length(message) between 1 and 2000),
  read_by_owner boolean not null default false,
  read_by_visitor boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists support_conversations_updated_at_idx
  on public.support_conversations (updated_at desc);

create index if not exists support_messages_conversation_created_idx
  on public.support_messages (conversation_id, created_at asc);

alter table public.support_conversations enable row level security;
alter table public.support_messages enable row level security;

-- Semua akses dilakukan melalui backend Vercel memakai SUPABASE_SECRET_KEY.
-- Jangan berikan key server tersebut ke browser.
revoke all on public.support_conversations from anon, authenticated;
revoke all on public.support_messages from anon, authenticated;
grant all on public.support_conversations to service_role;
grant all on public.support_messages to service_role;


-- Pemetaan pesan Telegram agar Owner cukup membalas dengan fitur Reply.
create table if not exists public.support_telegram_messages (
  telegram_chat_id text not null,
  telegram_message_id bigint not null,
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (telegram_chat_id, telegram_message_id)
);

alter table public.support_telegram_messages enable row level security;
revoke all on public.support_telegram_messages from anon, authenticated;
grant all on public.support_telegram_messages to service_role;
