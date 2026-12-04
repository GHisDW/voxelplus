import { getApiUrl } from './cloudConfig';
import { loadSession, saveSession, type StoredSession } from './cloudSession';

const REQUEST_TIMEOUT_MS = 20_000;

export class CloudApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code = 'REQUEST_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Override the bearer token (defaults to stored session). */
  token?: string | null;
  /** Skip auth header entirely (login/register/refresh). */
  unauthenticated?: boolean;
}

async function rawFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const base = getApiUrl();
  if (!base) throw new CloudApiError('Cloud API is not configured.', 0, 'NOT_CONFIGURED');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!opts.unauthenticated) {
    const token = opts.token !== undefined ? opts.token : loadSession()?.accessToken;
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    throw new CloudApiError(
      error instanceof Error ? error.message : 'Network request failed.',
      0,
      'NETWORK_ERROR'
    );
  }

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON response
  }

  if (!response.ok) {
    throw new CloudApiError(
      data?.error ?? `Request failed (HTTP ${response.status}).`,
      response.status,
      data?.code ?? 'REQUEST_FAILED'
    );
  }
  return data as T;
}

// ── Auth endpoints ──────────────────────────────────────────────────────────

export interface ApiSessionPayload {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  expiresAt: number;
  tokenType: string;
}

export interface ApiAuthResponse {
  session: ApiSessionPayload;
  user: { id: string; username: string };
  recoveryCodes?: string[];
}

export async function apiRegister(username: string, password: string): Promise<ApiAuthResponse> {
  const res = await rawFetch<ApiAuthResponse>('/auth/register', {
    method: 'POST',
    body: { username, password },
    unauthenticated: true
  });
  if (res.session) {
    saveSession({
      accessToken: res.session.accessToken,
      refreshToken: res.session.refreshToken,
      expiresAt: res.session.expiresAt ?? Date.now() + res.session.expiresIn * 1000,
      user: res.user
    });
  }
  return res;
}

export async function apiLogin(username: string, password: string): Promise<ApiAuthResponse> {
  const res = await rawFetch<ApiAuthResponse>('/auth/login', {
    method: 'POST',
    body: { username, password },
    unauthenticated: true
  });
  if (res.session) {
    saveSession({
      accessToken: res.session.accessToken,
      refreshToken: res.session.refreshToken,
      expiresAt: res.session.expiresAt ?? Date.now() + res.session.expiresIn * 1000,
      user: res.user
    });
  }
  return res;
}

export async function apiRecover(username: string, code: string, newPassword: string): Promise<ApiAuthResponse> {
  const res = await rawFetch<ApiAuthResponse>('/auth/recover', {
    method: 'POST',
    body: { username, code, newPassword },
    unauthenticated: true
  });
  if (res.session) {
    saveSession({
      accessToken: res.session.accessToken,
      refreshToken: res.session.refreshToken,
      expiresAt: res.session.expiresAt ?? Date.now() + res.session.expiresIn * 1000,
      user: res.user
    });
  }
  return res;
}

/** Refresh the stored session; returns false when the refresh token is dead. */
export async function apiRefresh(): Promise<boolean> {
  const session = loadSession();
  if (!session?.refreshToken) return false;
  try {
    const res = await rawFetch<{ session: ApiSessionPayload }>('/auth/refresh', {
      method: 'POST',
      body: { refreshToken: session.refreshToken },
      unauthenticated: true
    });
    saveSession({
      accessToken: res.session.accessToken,
      refreshToken: res.session.refreshToken,
      expiresAt: res.session.expiresAt ?? Date.now() + res.session.expiresIn * 1000,
      user: session.user
    });
    return true;
  } catch {
    return false;
  }
}

// ── Authenticated player endpoints ──────────────────────────────────────────

async function authedFetch<T>(path: string, opts: Omit<RequestOptions, 'token' | 'unauthenticated'> = {}): Promise<T> {
  // Refresh proactively when the access token is within 2 minutes of expiry.
  const session = loadSession();
  if (session && session.expiresAt - Date.now() < 120_000) {
    await apiRefresh();
  }
  try {
    return await rawFetch<T>(path, opts);
  } catch (error) {
    // One retry after a forced refresh on 401.
    if (error instanceof CloudApiError && error.status === 401) {
      if (await apiRefresh()) {
        return rawFetch<T>(path, opts);
      }
    }
    throw error;
  }
}

export interface CloudPlayerState {
  profile: {
    user_id: string;
    username: string;
    display_name: string;
    avatar_url: string | null;
    equipped_cosmetic_id: string | null;
    equipped_effect_id: string | null;
    created_at: string;
    last_active_at: string;
  } | null;
  wallet: {
    balance: number;
    lifetime_earned: number;
    lifetime_spent: number;
    last_transaction_id: string | null;
    updated_at: string;
  } | null;
  transactions: {
    id: string; type: 'earn' | 'spend'; amount: number;
    reason: string; source_id: string | null; created_at: string;
  }[];
  achievements: {
    achievement_id: string; current_value: number; unlocked: boolean;
    unlocked_at: string | null; reward_claimed: boolean; stages_claimed: number[];
  }[];
  cosmetics: { cosmetic_id: string; acquired_at: string; source: string }[];
  vpacks: { pack_id: string; acquired_at: string; price: number }[];
  kv: Record<string, unknown>;
  meta: { data_migrated: boolean };
  plan: { id: string; name: string; features: Record<string, unknown> } | null;
}

export function apiGetState(): Promise<CloudPlayerState> {
  return authedFetch<CloudPlayerState>('/player/state');
}

export function apiImportState(state: unknown): Promise<{ imported: boolean; reason?: string }> {
  return authedFetch('/player/import', { method: 'POST', body: { state } });
}

export function apiUpdateProfile(updates: Record<string, unknown>): Promise<{ profile: unknown }> {
  return authedFetch('/player/profile', { method: 'POST', body: updates });
}

export function apiWalletTransaction(tx: {
  id: string; type: 'earn' | 'spend'; amount: number; reason: string; sourceId?: string;
}): Promise<{ txId: string; wallet: { balance: number } }> {
  return authedFetch('/player/wallet-transaction', { method: 'POST', body: tx });
}

export function apiSyncAchievements(achievements: Record<string, unknown>): Promise<{ ok: boolean; count: number }> {
  return authedFetch('/player/achievements', { method: 'POST', body: { achievements } });
}

export function apiSyncCosmetics(cosmetics: Record<string, unknown>): Promise<{ ok: boolean; count: number }> {
  return authedFetch('/player/cosmetics', { method: 'POST', body: { cosmetics } });
}

export function apiSyncVpacks(vpacks: Record<string, unknown>): Promise<{ ok: boolean; count: number }> {
  return authedFetch('/player/vpacks', { method: 'POST', body: { vpacks } });
}

export function apiSyncKv(entries: Record<string, unknown>): Promise<{ ok: boolean; count: number }> {
  return authedFetch('/player/kv', { method: 'POST', body: { entries } });
}

export function apiListApiKeys(): Promise<{ apiKeys: unknown[] }> {
  return authedFetch('/account/api-keys');
}

export function apiCreateApiKey(label: string, scopes: string[]): Promise<{ apiKey: unknown; rawKey: string }> {
  return authedFetch('/account/api-keys', { method: 'POST', body: { label, scopes } });
}

export function apiRevokeApiKey(id: string): Promise<{ ok: boolean }> {
  return authedFetch(`/account/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getStoredSession(): StoredSession | null {
  return loadSession();
}

export function clearStoredSession(): void {
  // local clear lives in cloudSession; re-exported through the service layer
}
