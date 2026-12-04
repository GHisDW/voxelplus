import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { app } from 'electron';
import type {
  AchievementProgress,
  CloudAccountStatus,
  CloudAuthResult,
  CloudSyncResult,
  CosmeticOwnership,
  PlayerProfile,
  WalletState,
  WalletTransaction
} from '../../types';
import { PlayerDataStore, PlayerDataSchema, VPackOwnership } from '../../backend/player/playerDataStore';
import { ArcadeStore } from '../../backend/arcade/arcadeStore';
import { getApiUrl, setApiUrl } from './cloudConfig';
import {
  apiCreateApiKey,
  apiGetState,
  apiImportState,
  apiListApiKeys,
  apiLogin,
  apiRecover,
  apiRegister,
  apiRevokeApiKey,
  apiSyncAchievements,
  apiSyncCosmetics,
  apiSyncKv,
  apiSyncVpacks,
  apiUpdateProfile,
  apiWalletTransaction,
  CloudApiError,
  CloudPlayerState,
  getStoredSession
} from './cloudApi';
import { clearSession } from './cloudSession';

// Re-export the store's schema type under the name used below.
export type { PlayerDataSchema } from '../../backend/player/playerDataStore';

interface SyncState {
  /** Transaction ids already pushed to the cloud wallet. */
  txIds: string[];
  /** sha1 hashes of last-synced section payloads. */
  hashes: Record<string, string>;
  lastSyncAt: string | null;
}

const SYNC_DEBOUNCE_MS = 2_500;
const MAX_TRACKED_TX = 1_000;

function syncStatePath(): string {
  const dir = app ? app.getPath('userData') : path.join(process.cwd(), '.voxelplus');
  return path.join(dir, 'cloud-sync-state.json');
}

function loadSyncState(): SyncState {
  try {
    const target = syncStatePath();
    if (fs.existsSync(target)) {
      const parsed = JSON.parse(fs.readFileSync(target, 'utf-8'));
      return {
        txIds: Array.isArray(parsed.txIds) ? parsed.txIds.slice(-MAX_TRACKED_TX) : [],
        hashes: parsed.hashes && typeof parsed.hashes === 'object' ? parsed.hashes : {},
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null
      };
    }
  } catch {
    // corrupt → start fresh; server-side idempotency prevents duplicates
  }
  return { txIds: [], hashes: {}, lastSyncAt: null };
}

function saveSyncState(state: SyncState): void {
  try {
    const target = syncStatePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(state), 'utf-8');
  } catch {
    // non-fatal
  }
}

function hashSection(value: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex');
}

/**
 * CloudAccountService — the Electron-side orchestrator for Voxel+ accounts.
 *
 * The local PlayerDataStore remains the offline-first source of truth. When a
 * cloud session exists, mutations are pushed to the API (debounced) and the
 * local store is hydrated from cloud state on login. Wallet transactions are
 * pushed individually with their client-generated ids; the server applies
 * them idempotently inside a DB transaction, so balances can never double or
 * reset.
 */
export class CloudAccountService {
  private static instance: CloudAccountService | null = null;

  private syncState: SyncState = loadSyncState();
  private pushTimer: NodeJS.Timeout | null = null;
  private pushing = false;
  private lastSyncAt: string | null = this.syncState.lastSyncAt;
  private planInfo: { id: string; name: string } | null = null;
  private listeners = new Set<() => void>();

  public static getInstance(): CloudAccountService {
    if (!CloudAccountService.instance) {
      CloudAccountService.instance = new CloudAccountService();
    }
    return CloudAccountService.instance;
  }

  /** Subscribe to status changes (login/logout/sync). Returns unsubscribe. */
  public onStatusChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch { /* listener errors must not break sync */ }
    }
  }

  public isConfigured(): boolean {
    return getApiUrl() !== null;
  }

  public isSignedIn(): boolean {
    return getStoredSession() !== null;
  }

  public getUsername(): string | null {
    return getStoredSession()?.user.username ?? null;
  }

  public getStatus(): CloudAccountStatus {
    return {
      configured: this.isConfigured(),
      apiUrl: getApiUrl(),
      signedIn: this.isSignedIn(),
      username: this.getUsername(),
      planId: this.planInfo?.id ?? null,
      planName: this.planInfo?.name ?? null,
      lastSyncAt: this.lastSyncAt,
      syncPending: this.pushTimer !== null || this.pushing
    };
  }

  public configureApiUrl(url: string | null): CloudAccountStatus {
    setApiUrl(url);
    this.emit();
    return this.getStatus();
  }

  // ── Auth ──────────────────────────────────────────────────────────────────

  public async login(username: string, password: string): Promise<CloudAuthResult> {
    try {
      await apiLogin(username.trim(), password);
      await this.onSignedIn();
      return { success: true, username: username.trim() };
    } catch (error) {
      return { success: false, error: this.describe(error) };
    }
  }

  public async register(username: string, password: string): Promise<CloudAuthResult> {
    try {
      const res = await apiRegister(username.trim(), password);
      await this.onSignedIn();
      return { success: true, username: username.trim(), recoveryCodes: res.recoveryCodes ?? [] };
    } catch (error) {
      return { success: false, error: this.describe(error) };
    }
  }

  public async recover(username: string, code: string, newPassword: string): Promise<CloudAuthResult> {
    try {
      await apiRecover(username.trim(), code.trim(), newPassword);
      await this.onSignedIn();
      return { success: true, username: username.trim() };
    } catch (error) {
      return { success: false, error: this.describe(error) };
    }
  }

  public async logout(): Promise<void> {
    clearSession();
    this.planInfo = null;
    this.lastSyncAt = null;
    if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = null; }
    this.emit();
  }

  private async onSignedIn(): Promise<void> {
    // Pull cloud state first; import local data only when the account is fresh.
    try {
      await this.hydrateFromCloud();
      this.schedulePush(500);
    } catch (error) {
      console.warn('[cloud] post-login sync failed:', error);
    }
    this.emit();
  }

  // ── Hydration ─────────────────────────────────────────────────────────────

  private async hydrateFromCloud(): Promise<void> {
    const state = await apiGetState();
    this.planInfo = state.plan ? { id: state.plan.id, name: state.plan.name } : null;

    const store = PlayerDataStore.getInstance();

    // Fresh cloud account (local data never migrated up) → push the local
    // snapshot once. The server enforces this atomically via
    // account_meta.data_migrated, so it cannot run twice or overwrite data.
    if (state.meta?.data_migrated === false) {
      const snapshot = this.buildImportPayload(store);
      await apiImportState(snapshot);
      // Re-fetch after import so hydration sees the merged state.
      return this.hydrateFromCloud();
    }

    this.applyCloudState(store, state);
    this.markAllSynced(store);
    this.lastSyncAt = new Date().toISOString();
    saveSyncState({ ...this.syncState, lastSyncAt: this.lastSyncAt });
  }

  private buildImportPayload(store: PlayerDataStore): unknown {
    const data = store.getSnapshot();
    return {
      profile: data.profile,
      wallet: data.wallet,
      transactions: data.transactions,
      achievements: data.achievements,
      cosmetics: data.cosmetics,
      vpacks: data.vpacks
    };
  }

  private applyCloudState(store: PlayerDataStore, state: CloudPlayerState): void {
    const localProfile = store.getProfile();

    const profile: PlayerProfile = {
      id: localProfile.id, // local identity stays stable across devices
      displayName: state.profile?.display_name ?? localProfile.displayName,
      avatar: state.profile?.avatar_url ?? localProfile.avatar,
      equippedCosmeticId: state.profile?.equipped_cosmetic_id ?? localProfile.equippedCosmeticId,
      equippedEffectId: state.profile?.equipped_effect_id ?? localProfile.equippedEffectId,
      createdAt: state.profile?.created_at ?? localProfile.createdAt,
      lastActiveAt: state.profile?.last_active_at ?? new Date().toISOString()
    };

    const wallet: WalletState = state.wallet
      ? {
          balance: state.wallet.balance,
          lifetimeEarned: state.wallet.lifetime_earned,
          lifetimeSpent: state.wallet.lifetime_spent,
          lastTransactionId: state.wallet.last_transaction_id
        }
      : store.getWallet();

    const transactions: WalletTransaction[] = (state.transactions ?? []).map(t => ({
      id: t.id,
      type: t.type,
      amount: t.amount,
      reason: t.reason,
      sourceId: t.source_id ?? undefined,
      timestamp: t.created_at
    }));

    const achievements: Record<string, AchievementProgress> = {};
    for (const a of state.achievements ?? []) {
      achievements[a.achievement_id] = {
        achievementId: a.achievement_id,
        currentValue: a.current_value,
        unlocked: a.unlocked,
        unlockedAt: a.unlocked_at,
        rewardClaimed: a.reward_claimed,
        stagesClaimed: a.stages_claimed ?? []
      };
    }

    const cosmetics: Record<string, CosmeticOwnership> = {};
    for (const c of state.cosmetics ?? []) {
      cosmetics[c.cosmetic_id] = {
        cosmeticId: c.cosmetic_id,
        acquiredAt: c.acquired_at,
        source: (c.source as CosmeticOwnership['source']) || 'default'
      };
    }

    const vpacks: Record<string, VPackOwnership> = {};
    for (const v of state.vpacks ?? []) {
      vpacks[v.pack_id] = {
        packId: v.pack_id,
        acquiredAt: v.acquired_at,
        price: v.price
      };
    }

    const schema: PlayerDataSchema = {
      profile,
      wallet,
      transactions,
      achievements,
      cosmetics: { ...this.defaultCosmetics(), ...cosmetics },
      vpacks,
      _starterBonusGranted: true
    };
    store.save(schema);

    // Arcade key-value state.
    const arcade = ArcadeStore.getInstance();
    const kv = state.kv ?? {};
    if (kv.stocker && typeof kv.stocker === 'object') {
      arcade.save(kv.stocker as any, undefined);
    }
    if (kv.cookie && typeof kv.cookie === 'object') {
      arcade.save(undefined, kv.cookie as any);
    }
  }

  private defaultCosmetics(): Record<string, CosmeticOwnership> {
    // The store's own defaults always include the starter gem; preserve them.
    return {
      'cosmetic-gem-emerald': {
        cosmeticId: 'cosmetic-gem-emerald',
        acquiredAt: new Date().toISOString(),
        source: 'default'
      }
    };
  }

  private markAllSynced(store: PlayerDataStore): void {
    const data = store.getSnapshot();
    this.syncState.txIds = data.transactions.map(t => t.id).slice(-MAX_TRACKED_TX);
    this.syncState.hashes = {
      profile: hashSection(this.profilePayload(data.profile)),
      achievements: hashSection(data.achievements),
      cosmetics: hashSection(data.cosmetics),
      vpacks: hashSection(data.vpacks),
      kv: hashSection(this.kvPayload())
    };
    saveSyncState(this.syncState);
  }

  // ── Push (debounced dirty-section sync) ───────────────────────────────────

  /** Called by PlayerDataStore/ArcadeStore change hooks. */
  public notifyDataChanged(): void {
    if (!this.isSignedIn() || !this.isConfigured()) return;
    this.schedulePush(SYNC_DEBOUNCE_MS);
  }

  private schedulePush(delayMs: number): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      void this.pushDirty().catch(error => {
        console.warn('[cloud] sync push failed:', error);
      });
    }, delayMs);
    this.pushTimer.unref?.();
  }

  public async syncNow(): Promise<CloudSyncResult> {
    if (!this.isSignedIn()) return { success: false, error: 'Not signed in.' };
    if (!this.isConfigured()) return { success: false, error: 'Cloud API is not configured.' };
    try {
      await this.pushDirty();
      // Refresh plan info opportunistically.
      try { await this.hydratePlanOnly(); } catch { /* non-fatal */ }
      return { success: true };
    } catch (error) {
      return { success: false, error: this.describe(error) };
    }
  }

  private async hydratePlanOnly(): Promise<void> {
    const state = await apiGetState();
    this.planInfo = state.plan ? { id: state.plan.id, name: state.plan.name } : null;
    this.emit();
  }

  private async pushDirty(): Promise<void> {
    if (this.pushing) return;
    if (!this.isSignedIn()) return;
    this.pushing = true;
    try {
      const store = PlayerDataStore.getInstance();
      const data = store.getSnapshot();
      let changed = false;

      // Profile
      const profileHash = hashSection(this.profilePayload(data.profile));
      if (this.syncState.hashes.profile !== profileHash) {
        await apiUpdateProfile(this.profilePayload(data.profile));
        this.syncState.hashes.profile = profileHash;
        changed = true;
      }

      // Wallet transactions (individually idempotent by tx id)
      const synced = new Set(this.syncState.txIds);
      for (const tx of data.transactions) {
        if (synced.has(tx.id)) continue;
        await apiWalletTransaction({
          id: tx.id,
          type: tx.type,
          amount: tx.amount,
          reason: tx.reason,
          sourceId: tx.sourceId
        });
        synced.add(tx.id);
        this.syncState.txIds.push(tx.id);
        changed = true;
      }
      this.syncState.txIds = this.syncState.txIds.slice(-MAX_TRACKED_TX);

      // Achievements
      const achHash = hashSection(data.achievements);
      if (this.syncState.hashes.achievements !== achHash) {
        await apiSyncAchievements(data.achievements);
        this.syncState.hashes.achievements = achHash;
        changed = true;
      }

      // Cosmetics
      const cosHash = hashSection(data.cosmetics);
      if (this.syncState.hashes.cosmetics !== cosHash) {
        await apiSyncCosmetics(data.cosmetics);
        this.syncState.hashes.cosmetics = cosHash;
        changed = true;
      }

      // VPack ownership
      const vpackHash = hashSection(data.vpacks);
      if (this.syncState.hashes.vpacks !== vpackHash) {
        await apiSyncVpacks(data.vpacks);
        this.syncState.hashes.vpacks = vpackHash;
        changed = true;
      }

      // Arcade key-value state
      const kvHash = hashSection(this.kvPayload());
      if (this.syncState.hashes.kv !== kvHash) {
        await apiSyncKv(this.kvPayload());
        this.syncState.hashes.kv = kvHash;
        changed = true;
      }

      if (changed) {
        this.lastSyncAt = new Date().toISOString();
        this.syncState.lastSyncAt = this.lastSyncAt;
        saveSyncState(this.syncState);
        this.emit();
      }
    } finally {
      this.pushing = false;
    }
  }

  private profilePayload(profile: PlayerProfile): Record<string, unknown> {
    return {
      displayName: profile.displayName,
      avatar: profile.avatar,
      equippedCosmeticId: profile.equippedCosmeticId,
      equippedEffectId: profile.equippedEffectId
    };
  }

  private kvPayload(): Record<string, unknown> {
    const arcade = ArcadeStore.getInstance();
    return {
      stocker: arcade.getStockerData(),
      cookie: arcade.getCookieData()
    };
  }

  // ── Device API keys ───────────────────────────────────────────────────────

  public async listApiKeys(): Promise<unknown[]> {
    const res = await apiListApiKeys();
    return res.apiKeys;
  }

  public async createApiKey(label: string, scopes: string[]): Promise<{ apiKey: unknown; rawKey: string }> {
    return apiCreateApiKey(label, scopes);
  }

  public async revokeApiKey(id: string): Promise<void> {
    await apiRevokeApiKey(id);
  }

  private describe(error: unknown): string {
    if (error instanceof CloudApiError) return error.message;
    return error instanceof Error ? error.message : 'Unknown error';
  }
}
