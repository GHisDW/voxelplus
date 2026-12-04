import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { CloudSessionUser } from '../../types';

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds when the access token expires. */
  expiresAt: number;
  user: CloudSessionUser;
}

interface SessionFile {
  v: 1;
  enc?: boolean;
  data?: string; // base64 safeStorage payload when enc === true
  session?: StoredSession; // plaintext fallback when safeStorage unavailable
}

function sessionPath(): string {
  const dir = app ? app.getPath('userData') : path.join(process.cwd(), '.voxelplus');
  return path.join(dir, 'cloud-session.json');
}

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

export function loadSession(): StoredSession | null {
  try {
    const target = sessionPath();
    if (!fs.existsSync(target)) return null;
    const raw = JSON.parse(fs.readFileSync(target, 'utf-8')) as SessionFile;

    if (raw.enc && raw.data) {
      if (!canEncrypt()) return null; // cannot decrypt on this machine
      const json = safeStorage.decryptString(Buffer.from(raw.data, 'base64'));
      return JSON.parse(json) as StoredSession;
    }
    return raw.session ?? null;
  } catch {
    return null;
  }
}

export function saveSession(session: StoredSession): void {
  const target = sessionPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });

  if (canEncrypt()) {
    const encrypted = safeStorage.encryptString(JSON.stringify(session));
    const file: SessionFile = { v: 1, enc: true, data: encrypted.toString('base64') };
    fs.writeFileSync(target, JSON.stringify(file), 'utf-8');
  } else {
    // safeStorage unavailable (e.g. some Linux configs) — store plaintext but
    // keep it out of synced/cloud-backed folders is the user's responsibility.
    const file: SessionFile = { v: 1, session };
    fs.writeFileSync(target, JSON.stringify(file), 'utf-8');
  }
}

export function clearSession(): void {
  try {
    fs.rmSync(sessionPath(), { force: true });
  } catch {
    // ignore
  }
}
