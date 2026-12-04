import { Hono } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ApiEnv } from '../env.js';
import { createAnonClient } from '../env.js';
import {
  generateRecoveryCode,
  hashRecoveryCode,
  isValidPassword,
  isValidUsername,
  syntheticEmail
} from '../util.js';

interface AuthVariables {
  supabase: SupabaseClient; // service-role client
  anon: SupabaseClient;
  env: ApiEnv;
}

type AuthContext = { Variables: AuthVariables };

const RECOVERY_CODE_COUNT = 10;

function sessionPayload(session: {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type?: string;
}) {
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresIn: session.expires_in,
    expiresAt: Date.now() + session.expires_in * 1000,
    tokenType: session.token_type ?? 'bearer'
  };
}

export function authRoutes() {
  const app = new Hono<AuthContext>();

  // ── Register ──────────────────────────────────────────────────────────────
  app.post('/register', async c => {
    const { supabase, anon } = c.var;
    const body = await c.req.json().catch(() => null);
    const username = body?.username;
    const password = body?.password;

    if (!isValidUsername(username)) {
      return c.json({ error: 'Username must be 3-20 characters: letters, numbers, underscore.', code: 'INVALID_USERNAME' }, 400);
    }
    if (!isValidPassword(password)) {
      return c.json({ error: `Password must be ${8}-${128} characters.`, code: 'INVALID_PASSWORD' }, 400);
    }

    // Username uniqueness (citext → case-insensitive).
    const { data: existing } = await supabase
      .from('player_profiles')
      .select('user_id')
      .eq('username', username)
      .maybeSingle();
    if (existing) {
      return c.json({ error: 'That username is already taken.', code: 'USERNAME_TAKEN' }, 409);
    }

    const email = syntheticEmail();
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { username }
    });
    if (createError || !created.user) {
      return c.json({ error: 'Could not create account. Please try again.', code: 'REGISTER_FAILED' }, 500);
    }
    const userId = created.user.id;

    try {
      const { error } = await supabase.from('player_profiles').insert({
        user_id: userId,
        username,
        display_name: username
      });
      if (error) throw error;

      await supabase.from('wallets').insert({ user_id: userId });
      await supabase.from('account_meta').insert({ user_id: userId, synthetic_email: email });

      // TenantScale tenant: slug = username, owner membership.
      const { data: tenant, error: tenantError } = await supabase
        .from('tenants')
        .insert({
          name: username,
          slug: username.toLowerCase(),
          plan_id: 'free',
          voxel_user_id: userId
        })
        .select('id')
        .single();
      if (tenantError || !tenant) throw tenantError ?? new Error('tenant insert failed');

      const { error: memberError } = await supabase.from('tenant_users').insert({
        tenant_id: tenant.id,
        user_id: userId,
        role: 'owner',
        email
      });
      if (memberError) throw memberError;
    } catch (err) {
      // Roll back the auth user so a half-created account can't be logged into.
      await supabase.auth.admin.deleteUser(userId).catch(() => undefined);
      console.error('[auth] register provisioning failed:', err);
      return c.json({ error: 'Account provisioning failed. Please try again.', code: 'REGISTER_FAILED' }, 500);
    }

    // Recovery codes — shown once, stored hashed.
    const plainCodes: string[] = [];
    const rows = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const code = generateRecoveryCode();
      plainCodes.push(code);
      return { user_id: userId, code_hash: hashRecoveryCode(code) };
    });
    const { error: codeError } = await supabase.from('recovery_codes').insert(rows);
    if (codeError) {
      console.error('[auth] recovery code insert failed:', codeError);
    }

    // Establish a session immediately.
    const { data: signIn, error: signInError } = await anon.auth.signInWithPassword({ email, password });
    if (signInError || !signIn.session) {
      return c.json({
        error: 'Account created, but automatic sign-in failed. Please log in.',
        code: 'REGISTERED_LOGIN_REQUIRED',
        recoveryCodes: plainCodes
      }, 201);
    }

    return c.json({
      session: sessionPayload(signIn.session),
      user: { id: userId, username },
      recoveryCodes: plainCodes
    }, 201);
  });

  // ── Login ─────────────────────────────────────────────────────────────────
  app.post('/login', async c => {
    const { supabase, anon } = c.var;
    const body = await c.req.json().catch(() => null);
    const username = body?.username;
    const password = body?.password;

    if (!isValidUsername(username) || typeof password !== 'string' || !password) {
      return c.json({ error: 'Username and password are required.', code: 'INVALID_CREDENTIALS' }, 400);
    }

    const { data: profile } = await supabase
      .from('player_profiles')
      .select('user_id, username')
      .eq('username', username)
      .maybeSingle();

    const { data: meta } = profile
      ? await supabase.from('account_meta').select('synthetic_email').eq('user_id', profile.user_id).maybeSingle()
      : { data: null };

    if (!profile || !meta?.synthetic_email) {
      return c.json({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' }, 401);
    }

    const { data: signIn, error } = await anon.auth.signInWithPassword({
      email: meta.synthetic_email,
      password
    });
    if (error || !signIn.session) {
      return c.json({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' }, 401);
    }

    // Best-effort audit trail (tenant_id is NOT NULL — resolve it first).
    supabase.from('tenants').select('id').eq('voxel_user_id', profile.user_id).maybeSingle()
      .then(({ data: t }) => {
        if (!t) return;
        return supabase.from('audit_events').insert({
          tenant_id: t.id,
          actor_id: profile.user_id,
          actor_type: 'user',
          action: 'auth.login',
          resource: 'account',
          details: { username }
        });
      });

    return c.json({
      session: sessionPayload(signIn.session),
      user: { id: profile.user_id, username: profile.username }
    });
  });

  // ── Refresh ───────────────────────────────────────────────────────────────
  app.post('/refresh', async c => {
    const { anon } = c.var;
    const body = await c.req.json().catch(() => null);
    const refreshToken = body?.refreshToken ?? body?.refresh_token;
    if (typeof refreshToken !== 'string' || !refreshToken) {
      return c.json({ error: 'refreshToken is required.', code: 'INVALID_REQUEST' }, 400);
    }
    const { data, error } = await anon.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) {
      return c.json({ error: 'Session expired. Please log in again.', code: 'SESSION_EXPIRED' }, 401);
    }
    return c.json({ session: sessionPayload(data.session) });
  });

  // ── Recovery (no email — one-time recovery codes) ─────────────────────────
  app.post('/recover', async c => {
    const { supabase, anon } = c.var;
    const body = await c.req.json().catch(() => null);
    const username = body?.username;
    const code = body?.code;
    const newPassword = body?.newPassword;

    if (!isValidUsername(username) || typeof code !== 'string' || !code.trim()) {
      return c.json({ error: 'Username and recovery code are required.', code: 'INVALID_REQUEST' }, 400);
    }
    if (!isValidPassword(newPassword)) {
      return c.json({ error: `New password must be 8-128 characters.`, code: 'INVALID_PASSWORD' }, 400);
    }

    const { data: profile } = await supabase
      .from('player_profiles')
      .select('user_id')
      .eq('username', username)
      .maybeSingle();
    if (!profile) {
      return c.json({ error: 'Invalid username or recovery code.', code: 'RECOVERY_FAILED' }, 400);
    }

    const codeHash = hashRecoveryCode(code);
    const { data: codeRow } = await supabase
      .from('recovery_codes')
      .select('id')
      .eq('user_id', profile.user_id)
      .eq('code_hash', codeHash)
      .is('used_at', null)
      .maybeSingle();

    if (!codeRow) {
      return c.json({ error: 'Invalid username or recovery code.', code: 'RECOVERY_FAILED' }, 400);
    }

    const { error: updateError } = await supabase.auth.admin.updateUserById(profile.user_id, {
      password: newPassword
    });
    if (updateError) {
      return c.json({ error: 'Password reset failed. Please try again.', code: 'RECOVERY_FAILED' }, 500);
    }

    await supabase
      .from('recovery_codes')
      .update({ used_at: new Date().toISOString() })
      .eq('id', codeRow.id);

    // Sign the user in with the new password so they land in the app.
    const { data: meta } = await supabase
      .from('account_meta')
      .select('synthetic_email')
      .eq('user_id', profile.user_id)
      .maybeSingle();

    let session = null;
    if (meta?.synthetic_email) {
      const { data: signIn } = await anon.auth.signInWithPassword({
        email: meta.synthetic_email,
        password: newPassword
      });
      session = signIn.session ? sessionPayload(signIn.session) : null;
    }

    return c.json({ success: true, session, user: { id: profile.user_id, username } });
  });

  // ── Session info ──────────────────────────────────────────────────────────
  app.get('/me', async c => {
    const auth = c.req.header('authorization');
    if (!auth?.startsWith('Bearer ')) {
      return c.json({ error: 'Missing bearer token.', code: 'UNAUTHENTICATED' }, 401);
    }
    const { supabase, anon } = c.var;
    const { data, error } = await anon.auth.getUser(auth.slice(7));
    if (error || !data.user) {
      return c.json({ error: 'Invalid session.', code: 'UNAUTHENTICATED' }, 401);
    }
    const { data: profile } = await supabase
      .from('player_profiles')
      .select('username, display_name')
      .eq('user_id', data.user.id)
      .maybeSingle();
    return c.json({ user: { id: data.user.id, username: profile?.username ?? null, displayName: profile?.display_name ?? null } });
  });

  return app;
}
