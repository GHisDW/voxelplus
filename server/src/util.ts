import crypto from 'node:crypto';

export const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/**
 * Internal Supabase Auth identifier. The `.invalid` TLD is reserved by RFC
 * 2606 and can never receive mail, so no real email is ever fabricated or
 * required from the user. This address is never shown in the client.
 */
export function syntheticEmail(): string {
  return `vp-${crypto.randomUUID()}@accounts.voxelplus.invalid`;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1

/** Human-friendly recovery code, e.g. "K7Q2-M9XD-4TWB". */
export function generateRecoveryCode(): string {
  const bytes = crypto.randomBytes(12);
  const chars = Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

export function hashRecoveryCode(code: string): string {
  const normalized = code.replace(/-/g, '').toUpperCase();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export function isValidUsername(username: unknown): username is string {
  return typeof username === 'string' && USERNAME_RE.test(username);
}

export function isValidPassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length >= MIN_PASSWORD_LENGTH &&
    password.length <= MAX_PASSWORD_LENGTH
  );
}

/** API scopes a player may grant to their own device/third-party keys. */
export const PLAYER_KEY_SCOPES = [
  'read:profile',
  'read:wallet',
  'read:achievements',
  'write:wallet'
] as const;

export type PlayerKeyScope = (typeof PLAYER_KEY_SCOPES)[number];

export function isValidScopes(scopes: unknown): scopes is string[] {
  return (
    Array.isArray(scopes) &&
    scopes.length > 0 &&
    scopes.every(s => (PLAYER_KEY_SCOPES as readonly string[]).includes(s))
  );
}
