// Secrets for the room server (ADR-0002): ids, invite and member tokens, and
// the sealed box that keeps a host's OpenRouter key encrypted at rest.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

// 72 bits: a room or member id is a name, not a credential — the invite and
// the member token are what grant access.
export const newId = () => randomBytes(9).toString('base64url');

// 192 bits: invites and member tokens. Unguessable, URL-safe.
export const newSecret = () => randomBytes(24).toString('base64url');

// Member tokens are stored only as their hash, so a leaked database does not
// let anyone post as a member.
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

const b64 = (buf) => buf.toString('base64url');

// AES-256-GCM with a key derived from KEY_ENCRYPTION_SECRET (Render's
// environment — never the database). Sealed form: `v1.<iv>.<tag>.<ciphertext>`.
// A box sealed under one secret cannot be opened under another, and any
// tampering fails the GCM tag check.
export function createKeyBox(secret) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error('KEY_ENCRYPTION_SECRET must be set to at least 16 characters (a long random string; see README).');
  }
  const key = Buffer.from(hkdfSync('sha256', secret, 'huddle-ai', 'openrouter-key-v1', 32));
  return {
    seal(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return `v1.${b64(iv)}.${b64(cipher.getAuthTag())}.${b64(data)}`;
    },
    open(sealed) {
      const [version, iv, tag, data] = String(sealed).split('.');
      if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('not a sealed key');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}
