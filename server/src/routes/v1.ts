import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantScale, ApiKeyInfo } from '@tenantscale/sdk';
import { requireScope, type HonoAdapterOptions } from '@tenantscale/hono';
import type { ApiEnv } from '../env.js';

interface V1Variables {
  supabase: SupabaseClient;
  ts: TenantScale;
  env: ApiEnv;
  apiKey: ApiKeyInfo;
}

type V1Context = { Variables: V1Variables };

/** Resolve the tenant's linked Voxel+ player (auth.users id). */
async function voxelUserId(sb: SupabaseClient, tenantId: string): Promise<string | null> {
  const { data } = await sb.from('tenants').select('voxel_user_id').eq('id', tenantId).maybeSingle();
  return data?.voxel_user_id ?? null;
}

/**
 * Public machine-facing API authenticated by TenantScale API keys
 * (`x-api-key` or `Authorization: Bearer`). Every response is scoped to the
 * key's tenant — cross-tenant access is structurally impossible. Scope guards
 * are enforced per route via requireScope().
 */
export function v1Routes(opts: HonoAdapterOptions) {
  const app = new Hono<V1Context>();

  app.get('/me', async c => {
    const key = c.var.apiKey;
    const { data: tenant } = await c.var.supabase
      .from('tenants')
      .select('id, name, slug, plan_id, is_active')
      .eq('id', key.tenant_id)
      .maybeSingle();
    const plan = tenant ? await c.var.ts.plans.getPlanForTenant(key.tenant_id) : null;
    return c.json({
      tenant: tenant ?? null,
      plan: plan ? { id: plan.id, name: plan.name, features: plan.features } : null,
      scopes: key.scopes
    });
  });

  app.get('/profile', requireScope(opts, 'read:profile'), async c => {
    const uid = await voxelUserId(c.var.supabase, c.var.apiKey.tenant_id);
    if (!uid) return c.json({ error: 'No linked player profile.', code: 'NOT_FOUND' }, 404);
    const { data: profile } = await c.var.supabase
      .from('player_profiles')
      .select('username, display_name, created_at')
      .eq('user_id', uid)
      .maybeSingle();
    return c.json({ profile: profile ?? null });
  });

  app.get('/wallet', requireScope(opts, 'read:wallet'), async c => {
    const uid = await voxelUserId(c.var.supabase, c.var.apiKey.tenant_id);
    if (!uid) return c.json({ error: 'No linked player profile.', code: 'NOT_FOUND' }, 404);
    const { data: wallet } = await c.var.supabase
      .from('wallets')
      .select('balance, lifetime_earned, lifetime_spent, updated_at')
      .eq('user_id', uid)
      .maybeSingle();
    return c.json({ wallet: wallet ?? null });
  });

  app.get('/achievements', requireScope(opts, 'read:achievements'), async c => {
    const uid = await voxelUserId(c.var.supabase, c.var.apiKey.tenant_id);
    if (!uid) return c.json({ error: 'No linked player profile.', code: 'NOT_FOUND' }, 404);
    const { data } = await c.var.supabase
      .from('achievement_progress')
      .select('achievement_id, current_value, unlocked, unlocked_at')
      .eq('user_id', uid);
    return c.json({ achievements: data ?? [] });
  });

  return app;
}
