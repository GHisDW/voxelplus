-- TenantScale core schema (adapted from @tenantscale/sdk create-app template)
-- plus Voxel+-specific plans and the player-account linkage.
--
-- Mapping: each Voxel+ player account is a TenantScale tenant.
--   tenants.voxel_user_id  -> auth.users.id (one tenant per player)
--   tenants.slug           -> the player's username
--   tenant_users.user_id   -> auth.users.id with role 'owner'
--   api_keys               -> scoped device/third-party credentials
--   plans.features         -> Voxel+ entitlement flags (cloud_sync,
--                             premium_cosmetics, vp_monthly_cap, max_devices)
--
-- RLS is enabled on every table with NO authenticated policies: all access
-- goes through the Voxel+ API's service-role client (or the TenantScale SDK
-- inside it), so tenant data can never be read cross-tenant by a client JWT.

create extension if not exists pgcrypto;

-- ── Plans ───────────────────────────────────────────────────────────────────

create table if not exists public.plans (
  id            text primary key,
  name          text not null,
  description   text,
  price_monthly integer not null default 0, -- cents
  features      jsonb not null default '{}',
  limits        jsonb not null default '{}',
  max_users     integer,
  max_tenants   integer default 3,
  api_calls_per_day integer default 1000,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

insert into public.plans
  (id, name, description, price_monthly, features, limits, max_users, max_tenants, api_calls_per_day, sort_order)
values
  ('free', 'Voxel+ Free', 'Default player plan', 0,
   '{"cloud_sync": true, "premium_cosmetics": false, "vp_monthly_cap": 2500, "max_devices": 1, "audit_retention_days": 7, "webhooks": false}'::jsonb,
   '{}'::jsonb, 1, 1, 1000, 1),
  ('supporter', 'Voxel+ Supporter', 'Support development, unlock premium', 300,
   '{"cloud_sync": true, "premium_cosmetics": true, "vp_monthly_cap": null, "max_devices": 3, "audit_retention_days": 30, "webhooks": true}'::jsonb,
   '{}'::jsonb, 1, 1, 10000, 2),
  ('pro', 'Voxel+ Pro', 'Top tier support', 900,
   '{"cloud_sync": true, "premium_cosmetics": true, "vp_monthly_cap": null, "max_devices": 5, "audit_retention_days": 90, "webhooks": true, "priority_support": true}'::jsonb,
   '{}'::jsonb, 1, 1, 100000, 3)
on conflict (id) do nothing;

-- ── Tenants ─────────────────────────────────────────────────────────────────

create table if not exists public.tenants (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  slug          text unique not null,
  plan_id       text not null default 'free' references public.plans(id),
  features      jsonb not null default '{}',
  config        jsonb not null default '{}',
  settings      jsonb not null default '{}',
  metadata      jsonb not null default '{}',
  is_active     boolean not null default true,
  voxel_user_id uuid unique references auth.users(id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists idx_tenants_slug on public.tenants(slug);
create index if not exists idx_tenants_plan_id on public.tenants(plan_id);
create index if not exists idx_tenants_voxel_user on public.tenants(voxel_user_id);

-- ── Tenant users (player <-> tenant membership) ─────────────────────────────

create table if not exists public.tenant_users (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  user_id     uuid not null,
  email       text,
  role        text not null default 'member',
  invited_by  uuid references public.tenant_users(id),
  joined_at   timestamptz not null default now(),
  unique (user_id, tenant_id)
);

create index if not exists idx_tenant_users_tenant_id on public.tenant_users(tenant_id);
create index if not exists idx_tenant_users_user_id on public.tenant_users(user_id);

-- ── API keys (device / third-party credentials) ─────────────────────────────

create table if not exists public.api_keys (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  label         text not null,
  key_hash      text unique not null,
  key_prefix    text not null,
  scopes        text[] not null default '{read}',
  created_by    uuid,
  is_active     boolean not null default true,
  expires_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists idx_api_keys_tenant_id on public.api_keys(tenant_id);
create index if not exists idx_api_keys_key_hash on public.api_keys(key_hash);

-- ── Audit events ────────────────────────────────────────────────────────────

create table if not exists public.audit_events (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  actor_id    text,
  actor_type  text not null default 'user',
  action      text not null,
  resource    text not null,
  details     jsonb not null default '{}',
  ip          text,
  user_agent  text,
  created_at  timestamptz not null default now()
);

create index if not exists idx_audit_events_tenant_id on public.audit_events(tenant_id);
create index if not exists idx_audit_events_created_at on public.audit_events(created_at desc);

-- ── Webhooks ────────────────────────────────────────────────────────────────

create table if not exists public.webhooks (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  url         text not null,
  secret      text not null default encode(gen_random_bytes(32), 'hex'),
  events      text[] not null default '{}',
  description text not null default '',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists idx_webhooks_tenant_id on public.webhooks(tenant_id);

create table if not exists public.webhook_deliveries (
  id              uuid primary key default gen_random_uuid(),
  webhook_id      uuid not null references public.webhooks(id) on delete cascade,
  event_type      text not null,
  url             text not null,
  request_body    jsonb,
  response_status integer,
  status          text not null default 'pending',
  error_message   text,
  duration_ms     integer,
  created_at      timestamptz not null default now()
);

create index if not exists idx_webhook_deliveries_webhook on public.webhook_deliveries(webhook_id, created_at desc);

-- ── Subscriptions (Stripe billing — populated when billing is enabled) ──────

create table if not exists public.subscriptions (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references public.tenants(id) on delete cascade,
  stripe_subscription_id  text not null,
  stripe_customer_id      text not null,
  stripe_price_id         text not null,
  status                  text not null,
  plan_id                 text references public.plans(id),
  billing_interval        text,
  current_period_start    timestamptz,
  current_period_end      timestamptz,
  canceled_at             timestamptz,
  ended_at                timestamptz,
  trial_start             timestamptz,
  trial_end               timestamptz,
  metadata                jsonb not null default '{}',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (stripe_subscription_id)
);

create index if not exists idx_subscriptions_tenant on public.subscriptions(tenant_id);

-- ── Rate-limit counters (used by TenantScale RateLimiter) ───────────────────
-- The SDK calls the `increment_rate_limit` RPC once per authenticated API
-- request; it must atomically upsert today's counter and return the new count.

create table if not exists public.rate_limit_counters (
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  day        date not null,
  count      integer not null default 0,
  primary key (tenant_id, day)
);

create or replace function public.increment_rate_limit(
  p_tenant_id uuid,
  p_date      date
) returns table (current_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.rate_limit_counters (tenant_id, day, count)
    values (p_tenant_id, p_date, 1)
    on conflict (tenant_id, day)
    do update set count = rate_limit_counters.count + 1
    returning count into v_count;
  return query select v_count;
end $$;

revoke all on function public.increment_rate_limit(uuid, date) from public;
grant execute on function public.increment_rate_limit(uuid, date) to service_role;

-- ── Platform admins (TenantScale super_admin flag) ──────────────────────────
-- Rows here mark Voxel+ owner/staff accounts. The owner console and any
-- super-admin-guarded TenantScale routes check this table via the SDK's
-- validateSession(). Populate manually — never via the public API.

create table if not exists public.platform_admins (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  note        text,
  created_at  timestamptz not null default now()
);

-- ── Row Level Security: deny-by-default for client roles ────────────────────
-- Everything is accessed via the API's service role; enabling RLS with no
-- policies makes that explicit and blocks any future anon-key leakage.

do $$
declare t text;
begin
  foreach t in array array[
    'plans', 'tenants', 'tenant_users', 'api_keys', 'audit_events',
    'webhooks', 'webhook_deliveries', 'subscriptions',
    'rate_limit_counters', 'platform_admins'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
