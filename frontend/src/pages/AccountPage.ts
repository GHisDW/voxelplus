import { api } from '../services/api';
import { CloudAccountStatus } from '../../../electron/types';
import { NotificationToast } from '../components/NotificationToast';
import { describeIpcError } from '../services/errors';

type AuthTab = 'login' | 'register' | 'recover';

interface ApiKeyRow {
  id: string;
  label: string;
  key_prefix: string;
  scopes: string[];
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

const ALL_SCOPES = ['read:profile', 'read:wallet', 'read:achievements', 'write:wallet'];

export class AccountPage {
  private container: HTMLElement;
  private status: CloudAccountStatus | null = null;
  private authTab: AuthTab = 'login';
  private apiKeys: ApiKeyRow[] = [];
  private recoveryCodes: string[] | null = null;
  private revealedKey: string | null = null;

  constructor() {
    this.container = document.createElement('div');
    this.container.className = 'page-content animate-fade-in';
    this.container.style.cssText = 'padding: 24px; overflow-y: auto; height: 100%;';
  }

  public async render(): Promise<HTMLElement> {
    try {
      this.status = await api.getCloudStatus();
      if (this.status.signedIn) {
        try {
          this.apiKeys = (await api.cloudListApiKeys()) as ApiKeyRow[];
        } catch {
          this.apiKeys = [];
        }
      }
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
    this.draw();
    return this.container;
  }

  private draw(): void {
    const s = this.status;
    this.container.innerHTML = `
      <div style="max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px;">
        ${this.statusCard(s)}
        ${s?.signedIn ? this.accountCard(s) : this.authCard()}
        ${s?.signedIn ? this.apiKeysCard() : ''}
      </div>
    `;
    this.bind();
  }

  private statusCard(s: CloudAccountStatus | null): string {
    if (!s) return '';
    const dot = s.signedIn ? '#10b981' : s.configured ? '#f59e0b' : '#64748b';
    const label = s.signedIn
      ? `Signed in as @${s.username}${s.planName ? ` · ${s.planName}` : ''}`
      : s.configured ? 'Cloud API configured — not signed in' : 'Cloud accounts not configured';
    return `
      <div style="padding: 20px 24px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); display: flex; align-items: center; gap: 16px;">
        <span class="status-dot" style="background: ${dot}; width: 12px; height: 12px;"></span>
        <div style="flex: 1;">
          <div style="font-weight: 700; color: var(--text-primary);">${label}</div>
          <div class="muted" style="font-size: 0.78rem; color: var(--text-muted); margin-top: 2px;">
            ${s.apiUrl ? s.apiUrl : 'No API URL set'}
            ${s.lastSyncAt ? ` · last sync ${new Date(s.lastSyncAt).toLocaleString()}` : ''}
            ${s.syncPending ? ' · syncing…' : ''}
          </div>
        </div>
        ${s.signedIn ? `<button class="btn btn-secondary" id="acct-sync">Sync now</button>` : ''}
        <button class="btn btn-secondary" id="acct-refresh">Refresh</button>
      </div>`;
  }

  private authCard(): string {
    const s = this.status!;
    const tabs = (['login', 'register', 'recover'] as AuthTab[])
      .map(t => `<button class="btn ${this.authTab === t ? 'btn-primary' : 'btn-secondary'}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`)
      .join('');

    const form = this.authTab === 'recover'
      ? `
        <input id="acct-user" placeholder="Username" style="${inputStyle()}" />
        <input id="acct-code" placeholder="Recovery code (XXXX-XXXX-XXXX)" style="${inputStyle()}" />
        <input id="acct-pass" type="password" placeholder="New password (min 8 chars)" style="${inputStyle()}" />
      `
      : `
        <input id="acct-user" placeholder="Username (3-20 chars: a-z 0-9 _)" style="${inputStyle()}" />
        <input id="acct-pass" type="password" placeholder="Password (min 8 chars)" style="${inputStyle()}" />
      `;

    return `
      <div style="padding: 24px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg);">
        <h2 style="margin: 0 0 16px; font-size: 1.1rem;">${s.configured ? 'Account' : 'Configure cloud API'}</h2>
        ${!s.configured ? `
          <p class="muted" style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 0;">
            Enter the Voxel+ API URL to enable cloud accounts, cross-device sync, and the store.
          </p>
          <input id="acct-apiurl" placeholder="https://api.example.com" style="${inputStyle()}" value="${s.apiUrl ?? ''}" />
          <button class="btn btn-primary" id="acct-save-url" style="margin-top: 10px;">Save API URL</button>
        ` : `
          <div style="display: flex; gap: 8px; margin-bottom: 16px;">${tabs}</div>
          <div style="display: flex; flex-direction: column; gap: 10px; max-width: 380px;">
            ${form}
            <button class="btn btn-primary" id="acct-submit">${this.authTab === 'login' ? 'Sign in' : this.authTab === 'register' ? 'Create account' : 'Reset password'}</button>
          </div>
          ${this.authTab === 'register' ? `<p class="muted" style="font-size: 0.78rem; color: var(--text-muted); margin-top: 12px;">You will receive one-time recovery codes — store them somewhere safe. They are the only way to recover this account.</p>` : ''}
        `}
      </div>`;
  }

  private accountCard(s: CloudAccountStatus): string {
    return `
      <div style="padding: 24px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg);">
        <h2 style="margin: 0 0 8px; font-size: 1.1rem;">Signed in</h2>
        <p style="margin: 0 0 16px; font-size: 0.88rem; color: var(--text-secondary);">
          Your wallet, achievements, cosmetics, and arcade progress sync to the cloud while you're online.
          Playing offline keeps working locally and syncs next time you connect.
        </p>
        <button class="btn btn-secondary" id="acct-logout">Sign out</button>
      </div>`;
  }

  private apiKeysCard(): string {
    const rows = this.apiKeys.map(k => `
      <tr>
        <td style="padding: 8px;">${k.label}</td>
        <td style="padding: 8px; font-family: var(--font-mono); font-size: 0.78rem;">${k.key_prefix}…</td>
        <td style="padding: 8px; font-size: 0.78rem;">${(k.scopes || []).join(', ')}</td>
        <td style="padding: 8px; font-size: 0.78rem;">${k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'never'}</td>
        <td style="padding: 8px;">
          ${k.is_active ? `<button class="btn btn-secondary" data-revoke="${k.id}" style="padding: 4px 10px; font-size: 0.75rem;">Revoke</button>` : '<span style="font-size:0.75rem;color:var(--text-muted);">revoked</span>'}
        </td>
      </tr>`).join('');

    return `
      <div style="padding: 24px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg);">
        <h2 style="margin: 0 0 12px; font-size: 1.1rem;">Device &amp; API keys</h2>
        <p class="muted" style="font-size: 0.82rem; color: var(--text-secondary); margin-top: 0;">
          Scoped keys let tools and devices read your public profile, wallet, and achievements via the
          <code>/v1</code> API. The raw key is shown once at creation.
        </p>
        ${this.revealedKey ? `
          <div style="padding: 12px; margin-bottom: 14px; background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.4); border-radius: var(--radius-md);">
            <div style="font-size: 0.8rem; font-weight: 700; margin-bottom: 6px;">Copy this key now — it will not be shown again:</div>
            <code style="font-family: var(--font-mono); font-size: 0.85rem; word-break: break-all;">${this.revealedKey}</code>
            <button class="btn btn-secondary" id="acct-dismiss-key" style="margin-left: 10px; padding: 4px 12px; font-size: 0.75rem;">Done</button>
          </div>` : ''}
        <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 14px;">
          <input id="acct-key-label" placeholder="Key label (e.g. My PC)" style="${inputStyle()} max-width: 220px;" />
          ${ALL_SCOPES.map(sc => `
            <label style="font-size: 0.78rem; display: flex; gap: 4px; align-items: center;">
              <input type="checkbox" class="acct-scope" value="${sc}" ${sc.startsWith('read') ? 'checked' : ''} /> ${sc}
            </label>`).join('')}
          <button class="btn btn-primary" id="acct-create-key" style="padding: 8px 16px;">Create key</button>
        </div>
        ${this.apiKeys.length ? `
          <table style="width: 100%; border-collapse: collapse;">
            <thead><tr style="text-align: left; font-size: 0.72rem; color: var(--text-muted); text-transform: uppercase;">
              <th style="padding: 6px;">Label</th><th style="padding: 6px;">Prefix</th><th style="padding: 6px;">Scopes</th><th style="padding: 6px;">Last used</th><th style="padding: 6px;"></th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>` : '<p class="muted" style="font-size: 0.82rem; color: var(--text-muted);">No API keys yet.</p>'}
      </div>`;
  }

  private bind(): void {
    const s = this.status;
    const on = (id: string, fn: () => void) => {
      const el = this.container.querySelector(id);
      if (el) (el as HTMLElement).onclick = fn;
    };

    on('#acct-refresh', () => void this.refresh());
    on('#acct-sync', () => void this.doSync());
    on('#acct-logout', () => void this.doLogout());
    on('#acct-save-url', () => void this.saveApiUrl());
    on('#acct-submit', () => void this.submitAuth());
    on('#acct-create-key', () => void this.createKey());
    on('#acct-dismiss-key', () => { this.revealedKey = null; this.draw(); });

    this.container.querySelectorAll('[data-tab]').forEach(btn => {
      (btn as HTMLElement).onclick = () => {
        this.authTab = (btn as HTMLElement).getAttribute('data-tab') as AuthTab;
        this.draw();
      };
    });
    this.container.querySelectorAll('[data-revoke]').forEach(btn => {
      (btn as HTMLElement).onclick = () => void this.revokeKey((btn as HTMLElement).getAttribute('data-revoke')!);
    });
    void s;
  }

  private async refresh(): Promise<void> {
    try {
      this.status = await api.getCloudStatus();
      if (this.status.signedIn) this.apiKeys = (await api.cloudListApiKeys()) as ApiKeyRow[];
      this.draw();
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
  }

  private async doSync(): Promise<void> {
    NotificationToast.show('Syncing…', 'info');
    const res = await api.cloudSyncNow();
    NotificationToast.show(res.success ? 'Sync complete.' : `Sync failed: ${res.error}`, res.success ? 'success' : 'error');
    await this.refresh();
  }

  private async doLogout(): Promise<void> {
    await api.cloudLogout();
    this.apiKeys = [];
    this.revealedKey = null;
    NotificationToast.show('Signed out. Local data is unchanged.', 'info');
    await this.refresh();
  }

  private async saveApiUrl(): Promise<void> {
    const input = this.container.querySelector<HTMLInputElement>('#acct-apiurl');
    const url = input?.value.trim() || null;
    try {
      this.status = await api.configureCloudApi(url);
      NotificationToast.show(url ? 'Cloud API configured.' : 'Cloud API URL cleared.', 'success');
      this.draw();
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
  }

  private async submitAuth(): Promise<void> {
    const pass = this.container.querySelector<HTMLInputElement>('#acct-pass')?.value ?? '';
    try {
      if (this.authTab === 'recover') {
        const username = this.container.querySelector<HTMLInputElement>('#acct-user')?.value.trim() ?? '';
        const code = this.container.querySelector<HTMLInputElement>('#acct-code')?.value.trim() ?? '';
        const res = await api.cloudRecover(username, code, pass);
        if (!res.success) { NotificationToast.show(res.error || 'Recovery failed.', 'error'); return; }
        NotificationToast.show('Password reset. Welcome back!', 'success');
      } else {
        const username = this.container.querySelector<HTMLInputElement>('#acct-user')?.value.trim() ?? '';
        const res = this.authTab === 'login'
          ? await api.cloudLogin(username, pass)
          : await api.cloudRegister(username, pass);
        if (!res.success) { NotificationToast.show(res.error || 'Authentication failed.', 'error'); return; }
        if (res.recoveryCodes?.length) {
          this.recoveryCodes = res.recoveryCodes;
          this.showRecoveryCodes();
          return;
        }
        NotificationToast.show(this.authTab === 'login' ? `Welcome back, ${res.username}!` : 'Account created!', 'success');
      }
      await this.refresh();
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
  }

  private showRecoveryCodes(): void {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; z-index: 9999;';
    const panel = document.createElement('div');
    panel.style.cssText = 'max-width: 480px; width: 90%; padding: 28px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg);';
    panel.innerHTML = `
      <h2 style="margin: 0 0 8px; font-size: 1.15rem;">Save your recovery codes</h2>
      <p style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 0;">
        These codes are shown <strong>once</strong>. Each can be used a single time to reset your
        password — there is no email recovery. Store them somewhere safe.
      </p>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 16px 0; font-family: var(--font-mono); font-size: 0.9rem;">
        ${this.recoveryCodes!.map(c => `<div style="padding: 8px; background: var(--bg-elevated); border-radius: 6px; text-align: center;">${c}</div>`).join('')}
      </div>
      <button class="btn btn-primary" id="rc-done" style="width: 100%;">I saved my codes</button>
    `;
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    panel.querySelector('#rc-done')!.addEventListener('click', () => {
      overlay.remove();
      this.recoveryCodes = null;
      void this.refresh();
    });
  }

  private async createKey(): Promise<void> {
    const label = this.container.querySelector<HTMLInputElement>('#acct-key-label')?.value.trim() ?? '';
    if (!label) { NotificationToast.show('Enter a label for the key.', 'error'); return; }
    const scopes = Array.from(this.container.querySelectorAll<HTMLInputElement>('.acct-scope:checked')).map(el => el.value);
    if (scopes.length === 0) { NotificationToast.show('Select at least one scope.', 'error'); return; }
    try {
      const res = await api.cloudCreateApiKey(label, scopes);
      this.revealedKey = res.rawKey;
      NotificationToast.show('API key created.', 'success');
      await this.refresh();
      this.revealedKey = res.rawKey; // refresh() resets draw; re-set after
      this.draw();
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
  }

  private async revokeKey(id: string): Promise<void> {
    try {
      await api.cloudRevokeApiKey(id);
      NotificationToast.show('API key revoked.', 'success');
      await this.refresh();
    } catch (error) {
      NotificationToast.show(describeIpcError(error), 'error');
    }
  }
}

function inputStyle(): string {
  return 'padding: 10px 12px; border-radius: var(--radius-md); border: 1px solid var(--border-subtle); background: var(--bg-elevated); color: var(--text-primary); font-size: 0.88rem; width: 100%;';
}
