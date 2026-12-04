-- Voxel+ player accounts & cloud player-data schema.
--
-- Design notes:
--   * Every row is owned by an auth.users id (auth.uid() in RLS).
--   * Authenticated users may READ their own rows only. ALL writes go through
--     the Voxel+ Node API using the service role, so wallet balances, purchase
--     records and achievement rewards cannot be tampered with by a stolen or
--     modified client JWT alone.
--   * Wallet mutations are only ever performed by the security-definer RPCs at
--     the bottom of this file, inside a single transaction, so balances can
--     never be reset, duplicated, or partially applied.

create extension if not exists citext;
create extension if not exists pgcrypto;

-- ── Profiles ────────────────────────────────────────────────────────────────

create table if not exists public.player_profiles (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  username         citext not null unique,
  display_name     text not null,
  avatar_url       text,
  equipped_cosmetic_id text,
  equipped_effect_id  text,
  created_at       timestamptz not null default now(),
  last_active_at   timestamptz not null default now()
);

create index if not exists idx_player_profiles_username on public.player_profiles(username);

-- ── Wallet ──────────────────────────────────────────────────────────────────

create table if not exists public.wallets (
  user_id              uuid primary key references auth.users(id) on delete cascade,
  balance              integer not null default 0 check (balance >= 0),
  lifetime_earned      integer not null default 0 check (lifetime_earned >= 0),
  lifetime_spent       integer not null default 0 check (lifetime_spent >= 0),
  last_transaction_id  uuid,
  updated_at           timestamptz not null default now()
);

create table if not exists public.wallet_transactions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  type        text not null check (type in ('earn', 'spend')),
  amount      integer not null check (amount > 0),
  reason      text not null,
  source_id   text,
  created_at  timestamptz not null default now()
);

create index if not exists idx_wallet_tx_user on public.wallet_transactions(user_id, created_at desc);
create index if not exists idx_wallet_tx_source on public.wallet_transactions(user_id, source_id);

-- ── Achievements ────────────────────────────────────────────────────────────

create table if not exists public.achievement_progress (
  user_id         uuid not null references auth.users(id) on delete cascade,
  achievement_id  text not null,
  current_value   integer not null default 0,
  unlocked        boolean not null default false,
  unlocked_at     timestamptz,
  reward_claimed  boolean not null default false,
  stages_claimed  integer[] not null default '{}',
  updated_at      timestamptz not null default now(),
  primary key (user_id, achievement_id)
);

-- ── Cosmetics & VPack ownership ─────────────────────────────────────────────

create table if not exists public.cosmetic_ownership (
  user_id      uuid not null references auth.users(id) on delete cascade,
  cosmetic_id  text not null,
  acquired_at  timestamptz not null default now(),
  source       text not null check (source in ('purchase', 'achievement', 'default')),
  primary key (user_id, cosmetic_id)
);

create table if not exists public.vpack_ownership (
  user_id      uuid not null references auth.users(id) on delete cascade,
  pack_id      text not null,
  acquired_at  timestamptz not null default now(),
  price        integer not null default 0 check (price >= 0),
  primary key (user_id, pack_id)
);

-- ── Misc synced player state (arcade saves, settings blobs, etc.) ───────────

create table if not exists public.player_kv (
  user_id     uuid not null references auth.users(id) on delete cascade,
  key         text not null,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, key)
);

-- ── Account metadata ────────────────────────────────────────────────────────
-- synthetic_email: the internal Supabase Auth identifier
--   (<localpart>@accounts.voxelplus.invalid). Never shown to users.
-- data_migrated: set once the one-time local→cloud import has run, so an
--   existing player's wallet/achievements are never re-imported or reset.

create table if not exists public.account_meta (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  synthetic_email  text not null unique,
  data_migrated    boolean not null default false,
  created_at       timestamptz not null default now()
);

-- ── Recovery codes (no-email account recovery) ──────────────────────────────
-- Codes are generated at registration, shown once to the user, and stored
-- only as SHA-256 hashes. Using a code marks it consumed.

create table if not exists public.recovery_codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  code_hash   text not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists idx_recovery_codes_user on public.recovery_codes(user_id);
create index if not exists idx_recovery_codes_hash on public.recovery_codes(code_hash);

-- ── Row Level Security ──────────────────────────────────────────────────────
-- Read-own for every player table. No write policies for `authenticated`:
-- all mutations flow through the API's service-role client or the RPCs below.

alter table public.player_profiles      enable row level security;
alter table public.wallets              enable row level security;
alter table public.wallet_transactions  enable row level security;
alter table public.achievement_progress enable row level security;
alter table public.cosmetic_ownership   enable row level security;
alter table public.vpack_ownership      enable row level security;
alter table public.player_kv            enable row level security;
alter table public.account_meta         enable row level security;
alter table public.recovery_codes       enable row level security;

do $$
declare t text;
begin
  foreach t in array array[
    'player_profiles', 'wallets', 'wallet_transactions', 'achievement_progress',
    'cosmetic_ownership', 'vpack_ownership', 'player_kv', 'account_meta'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (user_id = auth.uid())',
      t || '_select_own', t
    );
  end loop;
end $$;

-- recovery_codes: no direct authenticated access at all (service role only).

-- ── Atomic wallet transaction ───────────────────────────────────────────────
-- Applies an earn/spend inside one transaction with a row lock on the wallet,
-- so concurrent purchases cannot overdraw or double-apply.

create or replace function public.voxel_apply_wallet_tx(
  p_user_id    uuid,
  p_type       text,
  p_amount     integer,
  p_reason     text,
  p_source_id  text default null,
  p_tx_id      uuid    default null
) returns table (tx_id uuid, balance integer, lifetime_earned integer, lifetime_spent integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx_id uuid := coalesce(p_tx_id, gen_random_uuid());
  v_bal   integer;
  v_le    integer;
  v_ls    integer;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;
  if p_type not in ('earn', 'spend') then
    raise exception 'invalid tx type' using errcode = '22023';
  end if;

  -- Idempotent replay: if this transaction id was already applied (e.g. a
  -- retried sync), return the current wallet without mutating anything.
  if p_tx_id is not null and exists (
    select 1 from public.wallet_transactions where id = p_tx_id
  ) then
    select w.balance, w.lifetime_earned, w.lifetime_spent
      into v_bal, v_le, v_ls
      from public.wallets w where w.user_id = p_user_id;
    return query select p_tx_id, v_bal, v_le, v_ls;
    return;
  end if;

  insert into public.wallets (user_id) values (p_user_id)
    on conflict (user_id) do nothing;

  select w.balance, w.lifetime_earned, w.lifetime_spent
    into v_bal, v_le, v_ls
    from public.wallets w where w.user_id = p_user_id
    for update;

  if p_type = 'spend' then
    if v_bal < p_amount then
      raise exception 'insufficient balance' using errcode = 'P0001';
    end if;
    v_bal := v_bal - p_amount;
    v_ls  := v_ls + p_amount;
  else
    v_bal := v_bal + p_amount;
    v_le  := v_le + p_amount;
  end if;

  insert into public.wallet_transactions (id, user_id, type, amount, reason, source_id)
    values (v_tx_id, p_user_id, p_type, p_amount, p_reason, p_source_id);

  update public.wallets
     set balance = v_bal,
         lifetime_earned = v_le,
         lifetime_spent = v_ls,
         last_transaction_id = v_tx_id,
         updated_at = now()
   where user_id = p_user_id;

  return query select v_tx_id, v_bal, v_le, v_ls;
end $$;

revoke all on function public.voxel_apply_wallet_tx(uuid, text, integer, text, text, uuid) from public;
grant execute on function public.voxel_apply_wallet_tx(uuid, text, integer, text, text, uuid) to service_role;

-- ── Atomic cosmetic purchase ────────────────────────────────────────────────
-- p_price is supplied by the API from its trusted catalogue; this function
-- verifies ownership, funds, deducts VP, records ownership and the transaction
-- in one shot. Returns the new balance.

create or replace function public.voxel_purchase_cosmetic(
  p_user_id     uuid,
  p_cosmetic_id text,
  p_price       integer
) returns table (balance integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance integer;
begin
  if exists (select 1 from public.cosmetic_ownership
             where user_id = p_user_id and cosmetic_id = p_cosmetic_id) then
    raise exception 'already owned' using errcode = 'P0001';
  end if;

  select w.balance into v_balance
    from public.wallets w where w.user_id = p_user_id
    for update;

  if v_balance is null or v_balance < p_price then
    raise exception 'insufficient balance' using errcode = 'P0001';
  end if;

  insert into public.cosmetic_ownership (user_id, cosmetic_id, source)
    values (p_user_id, p_cosmetic_id, 'purchase');

  perform public.voxel_apply_wallet_tx(
    p_user_id, 'spend', p_price,
    'Purchased cosmetic: ' || p_cosmetic_id, p_cosmetic_id);

  select w.balance into v_balance
    from public.wallets w where w.user_id = p_user_id;
  return query select v_balance;
end $$;

revoke all on function public.voxel_purchase_cosmetic(uuid, text, integer) from public;
grant execute on function public.voxel_purchase_cosmetic(uuid, text, integer) to service_role;

-- ── Achievement unlock / progress ───────────────────────────────────────────
-- Uniquely grants the VP reward the first time an achievement unlocks.

create or replace function public.voxel_unlock_achievement(
  p_user_id         uuid,
  p_achievement_id  text,
  p_current_value   integer,
  p_target          integer,
  p_reward_vp       integer
) returns table (newly_unlocked boolean, reward_granted integer, current_value integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.achievement_progress%rowtype;
  v_unlocked boolean := false;
  v_reward   integer := 0;
begin
  insert into public.achievement_progress
    (user_id, achievement_id, current_value, unlocked, unlocked_at)
    values (p_user_id, p_achievement_id, p_current_value,
            p_current_value >= p_target, case when p_current_value >= p_target then now() end)
    on conflict (user_id, achievement_id) do update
      set current_value = greatest(achievement_progress.current_value, excluded.current_value),
          unlocked = achievement_progress.unlocked or excluded.unlocked,
          unlocked_at = coalesce(achievement_progress.unlocked_at, excluded.unlocked_at),
          updated_at = now()
    returning * into v_row;

  if v_row.unlocked and not v_row.reward_claimed and p_reward_vp > 0 then
    perform public.voxel_apply_wallet_tx(
      p_user_id, 'earn', p_reward_vp,
      'Achievement: ' || p_achievement_id, 'achievement:' || p_achievement_id);
    update public.achievement_progress
       set reward_claimed = true
     where user_id = p_user_id and achievement_id = p_achievement_id;
    v_unlocked := true;
    v_reward   := p_reward_vp;
  end if;

  return query select v_unlocked, v_reward, v_row.current_value;
end $$;

revoke all on function public.voxel_unlock_achievement(uuid, text, integer, integer, integer) from public;
grant execute on function public.voxel_unlock_achievement(uuid, text, integer, integer, integer) to service_role;

-- ── One-time local → cloud import ───────────────────────────────────────────
-- Bulk-imports a local player-data snapshot for a fresh account. Guarded by
-- account_meta.data_migrated so it can run at most once per account and can
-- never overwrite cloud data afterwards.

create or replace function public.voxel_import_player_state(
  p_user_id uuid,
  p_state   jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_migrated boolean;
  w         jsonb;
  e         jsonb;
  r         record;
begin
  perform 1 from public.account_meta where user_id = p_user_id for update;
  select data_migrated into v_migrated from public.account_meta where user_id = p_user_id;

  if v_migrated is null then
    raise exception 'account_meta missing' using errcode = 'P0001';
  end if;
  if v_migrated then
    return jsonb_build_object('imported', false, 'reason', 'already_migrated');
  end if;

  -- Wallet: apply as a single earn of the local balance (starter bonus etc.
  -- are already baked into that balance), preserving lifetime counters.
  w := p_state -> 'wallet';
  if w is not null and coalesce((w ->> 'balance')::int, 0) > 0 then
    insert into public.wallets (user_id, balance, lifetime_earned, lifetime_spent)
      values (p_user_id,
              (w ->> 'balance')::int,
              coalesce((w ->> 'lifetimeEarned')::int, 0),
              coalesce((w ->> 'lifetimeSpent')::int, 0))
      on conflict (user_id) do update
        set balance = excluded.balance,
            lifetime_earned = excluded.lifetime_earned,
            lifetime_spent = excluded.lifetime_spent,
            updated_at = now();
  else
    insert into public.wallets (user_id) values (p_user_id)
      on conflict (user_id) do nothing;
  end if;

  -- Transactions (deduplicated by id).
  for e in select value from jsonb_array_elements(coalesce(p_state -> 'transactions', '[]'::jsonb)) loop
    insert into public.wallet_transactions (id, user_id, type, amount, reason, source_id, created_at)
      values ((e ->> 'id')::uuid, p_user_id, e ->> 'type', (e ->> 'amount')::int,
              coalesce(e ->> 'reason', ''), e ->> 'sourceId',
              coalesce((e ->> 'timestamp')::timestamptz, now()))
      on conflict (id) do nothing;
  end loop;

  -- Achievements.
  for r in select key, value from jsonb_each(coalesce(p_state -> 'achievements', '{}'::jsonb)) loop
    insert into public.achievement_progress
      (user_id, achievement_id, current_value, unlocked, unlocked_at, reward_claimed, stages_claimed)
      values (p_user_id, r.key,
              coalesce((r.value ->> 'currentValue')::int, 0),
              coalesce((r.value ->> 'unlocked')::boolean, false),
              (r.value ->> 'unlockedAt')::timestamptz,
              coalesce((r.value ->> 'rewardClaimed')::boolean, false),
              coalesce((select array_agg(x::int) from jsonb_array_elements_text(r.value -> 'stagesClaimed') x), '{}'))
      on conflict (user_id, achievement_id) do nothing;
  end loop;

  -- Cosmetics.
  for r in select key, value from jsonb_each(coalesce(p_state -> 'cosmetics', '{}'::jsonb)) loop
    insert into public.cosmetic_ownership (user_id, cosmetic_id, acquired_at, source)
      values (p_user_id, r.key,
              coalesce((r.value ->> 'acquiredAt')::timestamptz, now()),
              coalesce(r.value ->> 'source', 'default'))
      on conflict (user_id, cosmetic_id) do nothing;
  end loop;

  -- VPack ownership.
  for r in select key, value from jsonb_each(coalesce(p_state -> 'vpacks', '{}'::jsonb)) loop
    insert into public.vpack_ownership (user_id, pack_id, acquired_at, price)
      values (p_user_id, r.key,
              coalesce((r.value ->> 'acquiredAt')::timestamptz, now()),
              coalesce((r.value ->> 'price')::int, 0))
      on conflict (user_id, pack_id) do nothing;
  end loop;

  -- Profile fields that belong in player_profiles (display name, avatar,
  -- equipped items). username itself was set at registration.
  update public.player_profiles p set
    display_name        = coalesce(p_state #>> '{profile,displayName}', p.display_name),
    avatar_url          = p_state #>> '{profile,avatar}',
    equipped_cosmetic_id = p_state #>> '{profile,equippedCosmeticId}',
    equipped_effect_id   = p_state #>> '{profile,equippedEffectId}',
    last_active_at      = now()
  where p.user_id = p_user_id;

  update public.account_meta set data_migrated = true where user_id = p_user_id;

  return jsonb_build_object('imported', true);
end $$;

revoke all on function public.voxel_import_player_state(uuid, jsonb) from public;
grant execute on function public.voxel_import_player_state(uuid, jsonb) to service_role;
