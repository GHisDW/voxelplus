import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { SupabaseClient } from '@supabase/supabase-js';
import { TenantScale, TenantScaleError } from '@tenantscale/sdk';
import type { PortalSessionInfo, ApiKeyInfo } from '@tenantscale/sdk';
import {
  authenticateApiKey,
  rateLimitByApiKey,
  rateLimitByIp,
  requirePortalSession,
  requireSuperAdmin
} from '@tenantscale/hono';
import type { ApiEnv } from './env.js';
import { loadEnv, createServiceClient, createAnonClient } from './env.js';
import { authRoutes } from './routes/auth.js';
import { playerRoutes } from './routes/player.js';
import { accountRoutes } from './routes/account.js';
import { v1Routes } from './routes/v1.js';
import { ownerRoutes, serveOwnerConsole } from './routes/owner.js';

interface AppVariables {
  supabase: SupabaseClient;
  anon: SupabaseClient;
  ts: TenantScale;
  env: ApiEnv;
  portalSession: PortalSessionInfo;
  apiKey: ApiKeyInfo;
}

const env = loadEnv();
const supabase = createServiceClient(env);
const anon = createAnonClient(env);
const ts = new TenantScale({
  supabase,
  supabaseKey: env.supabaseServiceRoleKey,
  deploymentMode: 'self_hosted'
});
const tsOpts = { ts };

const app = new Hono<{ Variables: AppVariables }>();

app.use('*', cors({
  origin: env.corsOrigins ?? '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'x-api-key']
}));

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
});

// Inject shared services into every request context.
app.use('*', async (c, next) => {
  c.set('supabase', supabase);
  c.set('anon', anon);
  c.set('ts', ts);
  c.set('env', env);
  await next();
});

app.get('/health', c => c.json({ ok: true, service: 'voxelplus-api', time: new Date().toISOString() }));

// TenantScale middleware chains — order matters: authenticate first, then
// scope/role guards inside the routers.
app.use('/auth/*', rateLimitByIp(tsOpts));
app.use('/player/*', requirePortalSession(tsOpts));
app.use('/account/*', requirePortalSession(tsOpts));
app.use('/v1/*', authenticateApiKey(tsOpts), rateLimitByApiKey(tsOpts));
app.use('/owner/*', requirePortalSession(tsOpts), requireSuperAdmin(tsOpts));

app.route('/auth', authRoutes());
app.route('/player', playerRoutes());
app.route('/account', accountRoutes());
app.route('/v1', v1Routes(tsOpts));
app.route('/owner', ownerRoutes());

app.get('/owner-console', serveOwnerConsole);
app.get('/', c => c.json({
  service: 'voxelplus-api',
  endpoints: {
    auth: '/auth/{register,login,refresh,recover,me}',
    player: '/player/{state,import,profile,wallet-transaction,achievements,cosmetics,vpacks,kv}',
    account: '/account/api-keys',
    v1: '/v1/{me,profile,wallet,achievements}',
    owner: '/owner/* (super-admin)',
    console: '/owner-console'
  }
}));

app.onError((err, c) => {
  if (err instanceof TenantScaleError) {
    return c.json({ error: err.message, code: err.code }, err.statusCode as any);
  }
  console.error('[api] unhandled error:', err);
  return c.json({ error: 'Internal server error.', code: 'INTERNAL' }, 500);
});

serve({ fetch: app.fetch, port: env.port }, info => {
  console.log(`[voxelplus-api] listening on http://localhost:${info.port} (${env.nodeEnv})`);
});

process.on('SIGINT', () => { ts.destroy(); process.exit(0); });
process.on('SIGTERM', () => { ts.destroy(); process.exit(0); });
