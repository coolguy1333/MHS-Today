'use strict';
// The owner's backup download, locked with a passphrase the owner types on the Admin page, so a copy
// left in a Downloads folder can't be read without it. Standard building blocks from Node's crypto:
// scrypt turns the passphrase into a 256-bit key (a new random salt every time), and AES-256-GCM
// encrypts the whole backup and detects any change to it. The file is JSON:
//   { app: 'mhs-today-backup', encrypted: true, version: 1,
//     kdf: { name: 'scrypt', N, r, p, salt }, cipher: 'aes-256-gcm', iv, tag, data }   (base64)
// The passphrase itself is never stored or logged anywhere.
const crypto = require('node:crypto');

const APP = 'mhs-today-backup';
const MIN_PASSPHRASE = 10;
const MAX_PASSPHRASE = 200;
const KDF = { N: 2 ** 15, r: 8, p: 1 }; // ~32 MB of memory and a fraction of a second per try
const maxmem = (N, r) => 256 * N * r; // what scrypt needs, with room to spare

class BackupCryptError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

function checkPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) {
    throw new BackupCryptError(`Pick a passphrase of at least ${MIN_PASSPHRASE} characters`, 'short');
  }
  if (passphrase.length > MAX_PASSPHRASE) throw new BackupCryptError(`Keep the passphrase under ${MAX_PASSPHRASE} characters`, 'long');
}

// The header fields are bound to the encrypted data (GCM's additional data), so they can't be swapped.
const aadOf = (env) => Buffer.from(JSON.stringify([env.app, env.version, env.kdf, env.cipher, env.iv]));

function encryptBackup(obj, passphrase) {
  checkPassphrase(passphrase);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase.normalize('NFC'), salt, 32, { ...KDF, maxmem: maxmem(KDF.N, KDF.r) });
  const env = {
    app: APP, encrypted: true, version: 1,
    kdf: { name: 'scrypt', ...KDF, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm', iv: iv.toString('base64')
  };
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aadOf(env));
  const data = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()]);
  return { ...env, tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

const isEncryptedBackup = (v) => !!v && typeof v === 'object' && v.app === APP && v.encrypted === true;

function decryptBackup(env, passphrase) {
  if (!isEncryptedBackup(env) || env.version !== 1 || env.cipher !== 'aes-256-gcm' || !env.kdf || env.kdf.name !== 'scrypt') {
    throw new BackupCryptError('That is not an encrypted MHS Today backup', 'format');
  }
  if (typeof passphrase !== 'string' || !passphrase) throw new BackupCryptError('Type the backup\'s passphrase', 'missing');
  const { N, r, p } = env.kdf;
  // only settings this code could have written (a file can't make the server do unbounded work)
  if (!(Number.isInteger(N) && N >= 2 ** 14 && N <= 2 ** 17 && (N & (N - 1)) === 0 && Number.isInteger(r) && r >= 1 && r <= 16 && Number.isInteger(p) && p >= 1 && p <= 4)) {
    throw new BackupCryptError('That backup file has settings this version can\'t read', 'format');
  }
  const b64 = (s, len) => {
    const b = typeof s === 'string' ? Buffer.from(s, 'base64') : Buffer.alloc(0);
    if (len !== undefined && b.length !== len) throw new BackupCryptError('That backup file is damaged', 'format');
    return b;
  };
  const salt = b64(env.kdf.salt, 16), iv = b64(env.iv, 12), tag = b64(env.tag, 16), data = b64(env.data);
  const key = crypto.scryptSync(passphrase.normalize('NFC'), salt, 32, { N, r, p, maxmem: maxmem(N, r) });
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(aadOf(env));
  d.setAuthTag(tag);
  let plain;
  try { plain = Buffer.concat([d.update(data), d.final()]); } catch {
    throw new BackupCryptError('Wrong passphrase, or the file was changed', 'passphrase');
  }
  try { return JSON.parse(plain.toString('utf8')); } catch { throw new BackupCryptError('That backup file is damaged', 'format'); }
}

module.exports = { encryptBackup, decryptBackup, isEncryptedBackup, BackupCryptError, MIN_PASSPHRASE };
