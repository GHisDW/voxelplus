import { describe, it, expect } from 'vitest';
import {
  USERNAME_RE,
  generateRecoveryCode,
  hashRecoveryCode,
  isValidPassword,
  isValidScopes,
  isValidUsername,
  syntheticEmail
} from '../server/src/util';

describe('Voxel+ cloud account validation', () => {
  it('accepts valid usernames', () => {
    for (const u of ['abc', 'Player_1', 'A'.repeat(20), 'voxel_plus']) {
      expect(isValidUsername(u)).toBe(true);
    }
  });

  it('rejects invalid usernames', () => {
    for (const u of ['', 'ab', 'a'.repeat(21), 'has space', 'dash-ed', 'emoji🎮', 'dot.name', 42, null, undefined]) {
      expect(isValidUsername(u)).toBe(false);
    }
  });

  it('enforces password length bounds', () => {
    expect(isValidPassword('short')).toBe(false);
    expect(isValidPassword('longenough')).toBe(true);
    expect(isValidPassword('x'.repeat(128))).toBe(true);
    expect(isValidPassword('x'.repeat(129))).toBe(false);
    expect(isValidPassword(12345678)).toBe(false);
  });

  it('generates .invalid synthetic emails that are unique', () => {
    const a = syntheticEmail();
    const b = syntheticEmail();
    expect(a).toMatch(/^vp-[0-9a-f-]{36}@accounts\.voxelplus\.invalid$/);
    expect(a).not.toBe(b);
    // .invalid is RFC-2606 reserved — can never receive real mail.
    expect(a.endsWith('.invalid')).toBe(true);
  });

  it('generates recovery codes in XXXX-XXXX-XXXX form', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRecoveryCode()).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
  });

  it('hashes recovery codes case- and dash-insensitively', () => {
    const code = 'K7Q2-M9XD-4TWB';
    expect(hashRecoveryCode(code)).toBe(hashRecoveryCode('k7q2m9xd4twb'));
    expect(hashRecoveryCode(code)).toBe(hashRecoveryCode('K7Q2M9XD4TWB'));
    expect(hashRecoveryCode(code)).not.toBe(hashRecoveryCode('K7Q2-M9XD-4TWC'));
    expect(hashRecoveryCode(code)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('validates API key scopes against the player allow-list', () => {
    expect(isValidScopes(['read:profile'])).toBe(true);
    expect(isValidScopes(['read:profile', 'write:wallet'])).toBe(true);
    expect(isValidScopes(['admin:everything'])).toBe(false);
    expect(isValidScopes([])).toBe(false);
    expect(isValidScopes('read:profile')).toBe(false);
    expect(isValidScopes(null)).toBe(false);
  });

  it('username regex matches the documented contract', () => {
    expect(USERNAME_RE.test('ok_name_123')).toBe(true);
    expect(USERNAME_RE.test('no-dashes')).toBe(false);
  });
});
