import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantScale, PortalSessionInfo } from '@tenantscale/sdk';
import type { ApiEnv } from '../env.js';

interface PlayerVariables {
  supabase: SupabaseClient;
  ts: TenantScale;
  env: ApiEnv;
  portalSession: PortalSessionInfo;
}

type PlayerContext = { Variables: PlayerVariables };

const TX_TYPES = new Set(['earn', 'spend']);
const OWNERSHIP_SOURCES = new Set(['purchase', 'achievement', 'default']);

function badRequest(c: any, error: string, code = 'INVALID_REQUEST') {
  return c.json({ error, code }, 400);
}

export function playerRoutes() {
  const app = new Hono<PlayerContext>();

  const uid = (c: { var: PlayerVariables }) => c.var.portalSession.user_id;

  // ── Full state snapshot (used for hydration on login / device switch) ──────
  app.get('/state', async c => {
    const userId = uid(c);
    const sb = c.var.supabase;

    const [profile, wallet, txs, achievements, cosmetics, vpacks, kv, meta] = await Promise.all([
      sb.from('player_profiles').select('*').eq('user_id', userId).maybeSingle(),
      sb.from('wallets').select('*').eq('user_id', userId).maybeSingle(),
      sb.from('wallet_transactions').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(200),
      sb.from('achievement_progress').select('*').eq('user_id', userId),
      sb.from('cosmetic_ownership').select('*').eq('user_id', userId),
      sb.from('vpack_ownership').select('*').eq('user_id', userId),
      sb.from('player_kv').select('key, value').eq('user_id', userId),
      sb.from('account_meta').select('data_migrated').eq('user_id', userId).maybeSingle()
    ]);

    const tenant = c.var.portalSession.tenant_id
      ? await c.var.ts.plans.getPlanForTenant(c.var.portalSession.tenant_id)
      : null;

    return c.json({
      profile: profile.data,
      wallet: wallet.data,
      transactions: txs.data ?? [],
      achievements: achievements.data ?? [],
      cosmetics: cosmetics.data ?? [],
      vpacks: vpacks.data ?? [],
      kv: Object.fromEntries((kv.data ?? []).map(r => [r.key, r.value])),
      meta: { data_migrated: meta.data?.data_migrated === true },
      plan: tenant
        ? { id: tenant.id, name: tenant.name, features: tenant.features }
        : null
    });
  });

  // ── One-time local → cloud import ─────────────────────────────────────────
  app.post('/import', async c => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object' || !body.state || typeof body.state !== 'object') {
      return badRequest(c, 'state object is required.');
    }
    const { data, error } = await c.var.supabase.rpc('voxel_import_player_state', {
      p_user_id: uid(c),
      p_state: body.state
    });
    if (error) {
      console.error('[player] import failed:', error);
      return c.json({ error: 'Import failed.', code: 'IMPORT_FAILED' }, 500);
    }
    return c.json(data);
  });

  // ── Profile update ────────────────────────────────────────────────────────
  app.post('/profile', async c => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') return badRequest(c, 'JSON body required.');

    const updates: Record<string, unknown> = {};
    if (typeof body.displayName === 'string') {
      const name = body.displayName.trim().slice(0, 32);
      if (name) updates.display_name = name;
    }
    if (body.avatar === null || typeof body.avatar === 'string') {
      // Avatar data URLs can be large; cap defensively.
      updates.avatar_url = typeof body.avatar === 'string' && body.avatar.length < 200_000 ? body.avatar : null;
    }
    if (body.equippedCosmeticId === null || typeof body.equippedCosmeticId === 'string') {
      updates.equipped_cosmetic_id = body.equippedCosmeticId ?? null;
    }
    if (body.equippedEffectId === null || typeof body.equippedEffectId === 'string') {
      updates.equipped_effect_id = body.equippedEffectId ?? null;
    }
    updates.last_active_at = new Date().toISOString();

    const { data, error } = await c.var.supabase
      .from('player_profiles')
      .update(updates)
      .eq('user_id', uid(c))
      .select()
      .single();
    if (error) return c.json({ error: 'Profile update failed.', code: 'UPDATE_FAILED' }, 500);
    return c.json({ profile: data });
  });

  // ── Wallet transaction (idempotent by client-supplied tx id) ──────────────
  app.post('/wallet-transaction', async c => {
    const body = await c.req.json().catch(() => null);
    if (!body) return badRequest(c, 'JSON body required.');

    const type = body.type;
    const amount = body.amount;
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 256) : 'Sync';
    const sourceId = typeof body.sourceId === 'string' ? body.sourceId.slice(0, 128) : null;
    const txId = typeof body.id === 'string' && /^[0-9a-fA-F-]{36}$/.test(body.id) ? body.id : null;

    if (!TX_TYPES.has(type) || !Number.isInteger(amount) || amount <= 0 || amount > 1_000_000) {
      return badRequest(c, 'Invalid transaction.');
    }

    const { data, error } = await c.var.supabase.rpc('voxel_apply_wallet_tx', {
      p_user_id: uid(c),
      p_type: type,
      p_amount: amount,
      p_reason: reason,
      p_source_id: sourceId,
      p_tx_id: txId
    });
    if (error) {
      const insufficient = /insufficient/i.test(error.message ?? '');
      return c.json(
        { error: insufficient ? 'Insufficient VP balance.' : 'Transaction failed.', code: insufficient ? 'INSUFFICIENT_FUNDS' : 'TX_FAILED' },
        insufficient ? 402 : 500
      );
    }
    const row = Array.isArray(data) ? data[0] : data;
    return c.json({
      txId: row?.tx_id ?? txId,
      wallet: {
        balance: row?.balance ?? 0,
        lifetimeEarned: row?.lifetime_earned ?? 0,
        lifetimeSpent: row?.lifetime_spent ?? 0,
        lastTransactionId: row?.tx_id ?? txId
      }
    });
  });

  // ── Achievements (bulk upsert of progress records) ────────────────────────
  app.post('/achievements', async c => {
    const body = await c.req.json().catch(() => null);
    const records = body?.achievements;
    if (!records || typeof records !== 'object' || Array.isArray(records)) {
      return badRequest(c, 'achievements object is required.');
    }
    const userId = uid(c);
    const rows = Object.entries(records as Record<string, any>).slice(0, 500).map(([id, p]) => ({
      user_id: userId,
      achievement_id: String(id).slice(0, 128),
      current_value: Math.max(0, Math.floor(Number(p?.currentValue) || 0)),
      unlocked: Boolean(p?.unlocked),
      unlocked_at: p?.unlockedAt ?? null,
      reward_claimed: Boolean(p?.rewardClaimed),
      stages_claimed: Array.isArray(p?.stagesClaimed) ? p.stagesClaimed.map(Number).filter(Number.isFinite) : []
    }));
    if (rows.length === 0) return c.json({ ok: true, count: 0 });

    const { error } = await c.var.supabase
      .from('achievement_progress')
      .upsert(rows, { onConflict: 'user_id,achievement_id' });
    if (error) return c.json({ error: 'Achievement sync failed.', code: 'SYNC_FAILED' }, 500);
    return c.json({ ok: true, count: rows.length });
  });

  // ── Cosmetic ownership (bulk upsert) ──────────────────────────────────────
  app.post('/cosmetics', async c => {
    const body = await c.req.json().catch(() => null);
    const records = body?.cosmetics;
    if (!records || typeof records !== 'object' || Array.isArray(records)) {
      return badRequest(c, 'cosmetics object is required.');
    }
    const userId = uid(c);

    const rows: any[] = [];
    for (const [id, o] of Object.entries(records as Record<string, any>).slice(0, 500)) {
      const cosmeticId = String(id).slice(0, 128);
      const source = OWNERSHIP_SOURCES.has(o?.source) ? o.source : 'default';
      rows.push({
        user_id: userId,
        cosmetic_id: cosmeticId,
        acquired_at: o?.acquiredAt ?? new Date().toISOString(),
        source
      });
    }
    if (rows.length === 0) return c.json({ ok: true, count: 0 });

    const { error } = await c.var.supabase
      .from('cosmetic_ownership')
      .upsert(rows, { onConflict: 'user_id,cosmetic_id' });
    if (error) return c.json({ error: 'Cosmetic sync failed.', code: 'SYNC_FAILED' }, 500);
    return c.json({ ok: true, count: rows.length });
  });

  // ── VPack ownership (bulk upsert) ─────────────────────────────────────────
  app.post('/vpacks', async c => {
    const body = await c.req.json().catch(() => null);
    const records = body?.vpacks;
    if (!records || typeof records !== 'object' || Array.isArray(records)) {
      return badRequest(c, 'vpacks object is required.');
    }
    const userId = uid(c);
    const rows = Object.entries(records as Record<string, any>).slice(0, 500).map(([id, o]) => ({
      user_id: userId,
      pack_id: String(id).slice(0, 200),
      acquired_at: o?.acquiredAt ?? new Date().toISOString(),
      price: Math.max(0, Math.floor(Number(o?.price) || 0))
    }));
    if (rows.length === 0) return c.json({ ok: true, count: 0 });

    const { error } = await c.var.supabase
      .from('vpack_ownership')
      .upsert(rows, { onConflict: 'user_id,pack_id' });
    if (error) return c.json({ error: 'VPack sync failed.', code: 'SYNC_FAILED' }, 500);
    return c.json({ ok: true, count: rows.length });
  });

  // ── Key-value player state (arcade saves etc.) ────────────────────────────
  app.post('/kv', async c => {
    const body = await c.req.json().catch(() => null);
    const entries = body?.entries;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      return badRequest(c, 'entries object is required.');
    }
    const userId = uid(c);
    const rows = Object.entries(entries as Record<string, unknown>).slice(0, 100).map(([key, value]) => ({
      user_id: userId,
      key: String(key).slice(0, 128),
      value,
      updated_at: new Date().toISOString()
    }));
    if (rows.length === 0) return c.json({ ok: true, count: 0 });

    const { error } = await c.var.supabase
      .from('player_kv')
      .upsert(rows, { onConflict: 'user_id,key' });
    if (error) return c.json({ error: 'Sync failed.', code: 'SYNC_FAILED' }, 500);
    return c.json({ ok: true, count: rows.length });
  });

  return app;
}
