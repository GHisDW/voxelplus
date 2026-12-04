# Voxel+ Cloud Accounts, Sync & TenantScale

Voxel+ supports optional cloud accounts backed by **Supabase** (Postgres + Auth)
and a **TenantScale**-powered Node API (`server/`). Everything is opt-in: the
launcher works fully offline with the existing local `player-data.json`; cloud
features activate once an API URL is configured and a player signs in.

## Architecture

```
Electron renderer ──IPC──> main process ──HTTPS──> server/ (Hono, Node ≥22)
                                  │                    │  @tenantscale/sdk + @tenantscale/hono
                                  │                    │  SUPABASE_SERVICE_ROLE_KEY (server-only)
                                  ▼                    ▼
                          PlayerDataStore        Supabase Postgres + Auth
                          (local-first cache)    (source of truth when online)
```

- **Auth model:** Supabase Auth email+password, where the email is an internal
  synthetic address (`vp-<uuid>@accounts.voxelplus.invalid`). `.invalid` is an
  RFC-2606 reserved TLD — no real email is fabricated or required. Users only
  ever see their username. Passwords are hashed by Supabase Auth; the API
  never stores them.
- **Recovery:** no email exists, so registration issues **10 one-time recovery
  codes** (shown once, stored as SHA-256 hashes). `POST /auth/recover` consumes
  one code and resets the password via the service role.
- **Sessions:** standard Supabase JWTs (access + refresh). The Electron main
  process stores them in `userData/cloud-session.json`, encrypted with
  `safeStorage` when available, and refreshes proactively before expiry.
- **TenantScale mapping:** each player account is a tenant
  (`tenants.voxel_user_id → auth.users.id`, `slug → username`,
  `tenant_users.role = 'owner'`). The SDK provides API-key auth, plan
  resolution (`plans.features`), rate limiting, and audit logging.
- **Player data sync:** local `PlayerDataStore` stays the offline source of
  truth. On login the API returns the cloud snapshot; if the account has never
  been migrated (`account_meta.data_migrated`), the local snapshot is imported
  **once** via `voxel_import_player_state()` — a single transaction guarded by
  a flag, so wallet/achievements/purchases can never be reset, duplicated, or
  overwritten. Afterwards, dirty sections are pushed debounced:
  - profile → `POST /player/profile`
  - wallet txs → `POST /player/wallet-transaction` (idempotent by client tx id,
    applied atomically by `voxel_apply_wallet_tx()` with a row lock)
  - achievements / cosmetics / vpacks / arcade kv → bulk upserts
- **RLS:** all player tables allow `SELECT` for the owner only; **all writes
  go through the API's service-role client**, so a stolen user JWT cannot mint
  VP or grant cosmetics. TenantScale tables have RLS enabled with no
  authenticated policies (service-role only).

## One-time setup

### 1. Supabase project

1. https://supabase.com → New project (free tier).
2. **SQL Editor** → run both files in order:
   - `supabase/migrations/20261203000001_voxel_players.sql`
   - `supabase/migrations/20261203000002_tenantscale.sql`
3. **Project Settings → API** → copy **Project URL**, **anon/public key**,
   and **service-role key**.
4. Authentication → Sign In / Providers → Email: you may disable
   "Confirm email" (accounts are created with `email_confirm: true` anyway,
   but disabling avoids stray mail attempts to `.invalid` addresses).

### 2. API server

```bash
cd server
cp .env.example .env   # fill in SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
npm install
npm run dev            # tsx watch, http://localhost:8787
# or: npm run build && npm start   (Node loads .env automatically)
```

#### Deploy to production (Render — free tier works)

1. Push this repo to GitHub.
2. Render dashboard → **New → Blueprint** → connect the repo. `render.yaml`
   at the repo root configures a Docker web service (`server/Dockerfile`)
   with `/health` checks.
3. In the service's **Environment** tab, set `SUPABASE_URL`,
   `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (values from
   `server/.env`), leave `NODE_ENV=production`.
4. Deploy. You get `https://voxelplus-api.onrender.com` (or your chosen
   name). Free-tier services sleep when idle — the first request after
   ~15 min takes ~30 s to wake; the launcher's sync retries, so this is
   tolerable, or use a paid instance / another host for always-on.

Other hosts (Railway, Fly.io, VPS): run `node --env-file=.env
dist/src/index.js` from `server/` after `npm ci && npm run build` — any
Node ≥22 host works. The service-role key must **never** be shipped inside
the Electron app or committed to git.

### 3. Launcher

- Dev: `VOXEL_API_URL=http://localhost:8787 npm run app:dev`
- Or in-app: **Account** page → paste the API URL → Save.
- Then **Register** (save the recovery codes!) or **Sign in**.

### 4. Owner console

1. Register a normal player account, then in Supabase SQL Editor:

   ```sql
   insert into public.platform_admins (user_id, note)
   select user_id, 'owner' from public.player_profiles where username = 'YOUR_USERNAME';
   ```

2. Open `http://<api-host>/owner-console`, sign in with that account.
   The console shows tenant/player counts, plans, audit events, and can change
   plans or suspend tenants. All `/owner/*` routes require a portal session +
   `requireSuperAdmin` (the `platform_admins` table).

## API surface

| Route | Auth | Purpose |
|---|---|---|
| `POST /auth/register` `/login` `/refresh` `/recover` | none (rate-limited by IP on register) | account lifecycle |
| `GET /auth/me` | user JWT | session check |
| `GET /player/state` | user JWT (portal session) | full cloud snapshot + plan |
| `POST /player/import` | user JWT | one-time local→cloud migration |
| `POST /player/{profile,wallet-transaction,achievements,cosmetics,vpacks,kv}` | user JWT | section sync |
| `GET/POST/DELETE /account/api-keys` | user JWT | device key management (plan-limited) |
| `GET /v1/{me,profile,wallet,achievements}` | TenantScale API key + scopes | third-party/device API |
| `GET/POST /owner/*` | user JWT + super admin | owner console backend |

### Device API keys

Players can mint scoped keys (`read:profile`, `read:wallet`,
`read:achievements`, `write:wallet`) from the Account page. Keys are hashed
(SHA-256) at rest, shown once, revocable, and every `/v1` call is
tenant-isolated and plan-rate-limited by the SDK.

## Plans

Seeded in migration 2: `free`, `supporter`, `pro` with `features` JSONB
(`cloud_sync`, `premium_cosmetics`, `vp_monthly_cap`, `max_devices`,
`audit_retention_days`, `webhooks`). Resolve via `ts.plans.getPlanForTenant()`
or `hasPlanFeature()` / `getPlanLimit()`. Change a player's plan from the
owner console.

## Security notes

- Service-role key lives only in `server/.env` (gitignored).
- Session tokens are `safeStorage`-encrypted at rest in the app.
- All renderer→main inputs pass the existing `ipc/validate.ts` validators.
- API validates username/password format, scopes, UUIDs, and amount bounds.
- Recovery codes are single-use, hashed, and never logged.
- The owner console is a static page that calls the JSON API with a bearer
  token; it contains no secrets.

## Known limitations / next steps

- Wallet sync is replica-style: the server validates each transaction
  (positive int, sufficient balance for spends) but the local engine remains
  the awarding authority. A future iteration can move purchases/earnings to
  server-authoritative RPCs.
- Multi-device concurrent play can diverge until next sync (last-writer-wins
  per section; wallet txs are idempotent by id).
- Stripe billing is wired into TenantScale (`StripeClient`) but not enabled;
  add `STRIPE_SECRET_KEY` + webhook endpoint when ready.
- Avatar data URLs are capped at ~200 KB server-side.
