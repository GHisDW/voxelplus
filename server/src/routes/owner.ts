import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantScale, PortalSessionInfo } from '@tenantscale/sdk';
import type { ApiEnv } from '../env.js';

interface OwnerVariables {
  supabase: SupabaseClient;
  ts: TenantScale;
  env: ApiEnv;
  portalSession: PortalSessionInfo;
}

type OwnerContext = { Variables: OwnerVariables };

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Owner console API — every route requires a portal session AND the
 * platform_admins super-admin flag (enforced by requireSuperAdmin middleware
 * mounted in index.ts).
 */
export function ownerRoutes() {
  const app = new Hono<OwnerContext>();

  app.get('/overview', async c => {
    const sb = c.var.supabase;
    const [tenants, players, keys, auditToday] = await Promise.all([
      sb.from('tenants').select('id', { count: 'exact', head: true }),
      sb.from('player_profiles').select('user_id', { count: 'exact', head: true }),
      sb.from('api_keys').select('id', { count: 'exact', head: true }).eq('is_active', true),
      sb.from('audit_events').select('id', { count: 'exact', head: true })
        .gte('created_at', new Date(Date.now() - 86_400_000).toISOString())
    ]);
    return c.json({
      tenants: tenants.count ?? 0,
      players: players.count ?? 0,
      activeApiKeys: keys.count ?? 0,
      auditEvents24h: auditToday.count ?? 0
    });
  });

  app.get('/tenants', async c => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500);
    const { data, error } = await c.var.supabase
      .from('tenants')
      .select('id, name, slug, plan_id, is_active, voxel_user_id, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) return c.json({ error: 'Failed to load tenants.', code: 'LIST_FAILED' }, 500);

    const { data: profiles } = await c.var.supabase
      .from('player_profiles')
      .select('user_id, username');
    const nameByUser = new Map((profiles ?? []).map(p => [p.user_id, p.username]));

    return c.json({
      tenants: (data ?? []).map(t => ({
        ...t,
        username: t.voxel_user_id ? nameByUser.get(t.voxel_user_id) ?? null : null
      }))
    });
  });

  app.get('/audit-events', async c => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500);
    const { data, error } = await c.var.supabase
      .from('audit_events')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) return c.json({ error: 'Failed to load audit events.', code: 'LIST_FAILED' }, 500);
    return c.json({ events: data ?? [] });
  });

  app.get('/plans', async c => {
    const { data, error } = await c.var.supabase
      .from('plans')
      .select('*')
      .order('sort_order');
    if (error) return c.json({ error: 'Failed to load plans.', code: 'LIST_FAILED' }, 500);
    return c.json({ plans: data ?? [] });
  });

  app.post('/tenants/:id/plan', async c => {
    const id = c.req.param('id');
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) return c.json({ error: 'Invalid tenant id.', code: 'INVALID_REQUEST' }, 400);
    const body = await c.req.json().catch(() => null);
    const planId = body?.plan_id ?? body?.planId;
    if (typeof planId !== 'string' || !planId) {
      return c.json({ error: 'plan_id is required.', code: 'INVALID_REQUEST' }, 400);
    }
    const { data: plan } = await c.var.supabase.from('plans').select('id').eq('id', planId).maybeSingle();
    if (!plan) return c.json({ error: 'Unknown plan.', code: 'UNKNOWN_PLAN' }, 400);

    const { error } = await c.var.supabase
      .from('tenants')
      .update({ plan_id: planId, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) return c.json({ error: 'Plan update failed.', code: 'UPDATE_FAILED' }, 500);

    c.var.ts.plans.invalidate(id);
    c.var.ts.logAuditEvent({
      tenant_id: id,
      actor_id: c.var.portalSession.user_id,
      actor_type: 'admin_api',
      action: 'tenant.plan_change',
      resource: 'tenant',
      details: { plan_id: planId }
    });
    return c.json({ ok: true });
  });

  app.post('/tenants/:id/status', async c => {
    const id = c.req.param('id');
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) return c.json({ error: 'Invalid tenant id.', code: 'INVALID_REQUEST' }, 400);
    const body = await c.req.json().catch(() => null);
    if (typeof body?.is_active !== 'boolean') {
      return c.json({ error: 'is_active boolean is required.', code: 'INVALID_REQUEST' }, 400);
    }
    const { error } = await c.var.supabase
      .from('tenants')
      .update({ is_active: body.is_active, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) return c.json({ error: 'Status update failed.', code: 'UPDATE_FAILED' }, 500);

    c.var.ts.logAuditEvent({
      tenant_id: id,
      actor_id: c.var.portalSession.user_id,
      actor_type: 'admin_api',
      action: body.is_active ? 'tenant.activate' : 'tenant.suspend',
      resource: 'tenant'
    });
    return c.json({ ok: true });
  });

  app.get('/api-keys', async c => {
    const { data, error } = await c.var.supabase
      .from('api_keys')
      .select('id, tenant_id, label, key_prefix, scopes, is_active, last_used_at, created_at')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) return c.json({ error: 'Failed to load API keys.', code: 'LIST_FAILED' }, 500);
    return c.json({ apiKeys: data ?? [] });
  });

  return app;
}

/** Serve the owner console HTML (same-origin, calls the JSON API above). */
export async function serveOwnerConsole(c: any) {
  try {
    const html = await readFile(path.join(__dirname, '../../public/owner.html'), 'utf-8');
    return c.html(html);
  } catch {
    return c.text('Owner console not found. Build the server first (npm run build).', 404);
  }
}
