import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantScale, PortalSessionInfo } from '@tenantscale/sdk';
import type { ApiEnv } from '../env.js';
import { isValidScopes } from '../util.js';

interface AccountVariables {
  supabase: SupabaseClient;
  ts: TenantScale;
  env: ApiEnv;
  portalSession: PortalSessionInfo;
}

type AccountContext = { Variables: AccountVariables };

/**
 * Device / third-party API key management for the signed-in player.
 * Keys are TenantScale api_keys rows scoped to the player's tenant, hashed at
 * rest, and shown in plaintext exactly once at creation.
 */
export function accountRoutes() {
  const app = new Hono<AccountContext>();

  const tenantId = (c: { var: AccountVariables }) => c.var.portalSession.tenant_id;

  app.get('/api-keys', async c => {
    const tid = tenantId(c);
    if (!tid) return c.json({ error: 'No tenant associated with this account.', code: 'NO_TENANT' }, 400);
    const { data, error } = await c.var.supabase
      .from('api_keys')
      .select('id, label, key_prefix, scopes, is_active, expires_at, last_used_at, created_at')
      .eq('tenant_id', tid)
      .order('created_at', { ascending: false });
    if (error) return c.json({ error: 'Failed to list API keys.', code: 'LIST_FAILED' }, 500);
    return c.json({ apiKeys: data ?? [] });
  });

  app.post('/api-keys', async c => {
    const tid = tenantId(c);
    if (!tid) return c.json({ error: 'No tenant associated with this account.', code: 'NO_TENANT' }, 400);

    const body = await c.req.json().catch(() => null);
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 64) : '';
    const scopes = body?.scopes;
    if (!label) return c.json({ error: 'label is required.', code: 'INVALID_REQUEST' }, 400);
    if (!isValidScopes(scopes)) {
      return c.json({ error: 'Invalid scopes.', code: 'INVALID_SCOPES' }, 400);
    }

    // Plan enforcement: max_api_keys from the tenant's plan.
    const limit = await c.var.ts.plans.getPlanLimit(tid, 'max_api_keys');
    if (limit !== null) {
      const { count } = await c.var.supabase
        .from('api_keys')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tid)
        .eq('is_active', true);
      if ((count ?? 0) >= limit) {
        return c.json({
          error: `Your plan allows at most ${limit} active API key${limit === 1 ? '' : 's'}.`,
          code: 'PLAN_LIMIT_REACHED',
          limit,
          current: count ?? 0
        }, 403);
      }
    }

    const generated = c.var.ts.generateApiKey();
    const { data, error } = await c.var.supabase
      .from('api_keys')
      .insert({
        tenant_id: tid,
        label,
        key_hash: generated.keyHash,
        key_prefix: generated.keyPrefix,
        scopes,
        created_by: c.var.portalSession.user_id
      })
      .select('id, label, key_prefix, scopes, created_at')
      .single();
    if (error) return c.json({ error: 'Failed to create API key.', code: 'CREATE_FAILED' }, 500);

    c.var.ts.logAuditEvent({
      tenant_id: tid,
      actor_id: c.var.portalSession.user_id,
      actor_type: 'user',
      action: 'api_key.create',
      resource: 'api_key',
      details: { label, key_prefix: generated.keyPrefix }
    });

    // rawKey is returned exactly once — it is never stored.
    return c.json({ apiKey: data, rawKey: generated.rawKey }, 201);
  });

  app.delete('/api-keys/:id', async c => {
    const tid = tenantId(c);
    if (!tid) return c.json({ error: 'No tenant associated with this account.', code: 'NO_TENANT' }, 400);
    const id = c.req.param('id');
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) {
      return c.json({ error: 'Invalid key id.', code: 'INVALID_REQUEST' }, 400);
    }
    const { error } = await c.var.supabase
      .from('api_keys')
      .update({ is_active: false })
      .eq('id', id)
      .eq('tenant_id', tid);
    if (error) return c.json({ error: 'Failed to revoke API key.', code: 'REVOKE_FAILED' }, 500);

    c.var.ts.logAuditEvent({
      tenant_id: tid,
      actor_id: c.var.portalSession.user_id,
      actor_type: 'user',
      action: 'api_key.revoke',
      resource: 'api_key',
      details: { key_id: id }
    });
    return c.json({ ok: true });
  });

  return app;
}
