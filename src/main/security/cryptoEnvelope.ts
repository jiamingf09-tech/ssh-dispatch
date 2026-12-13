import crypto from 'node:crypto';
import type { LockPolicy } from '../../shared/types';

export interface WrappedKeySlot {
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface PasskeySlotRecord {
  id: string;
  label: string;
  credentialId: string;
  publicKeyBase64Url: string;
  counter: number;
  transports?: string[];
  createdAt: string;
  lastUsedAt?: string;
  sealedSecret: string;
  wrappedDek: WrappedKeySlot;
}

export interface TotpSlotRecord {
  enabled: boolean;
  iv: string;
  tag: string;
  ciphertext: string; // encrypted TOTP base32 secret under DEK (stored inside payload too, plus slot for quick unlock)
  sealedUnlockSecret: string;
  wrappedDek: WrappedKeySlot;
  lastVerifiedStep: number;
}

export interface EncryptedVaultFile {
  version: 1;
  lockPolicy: LockPolicy;
  passwordSlot: WrappedKeySlot;
  recoverySlot: WrappedKeySlot;
  passkeySlots: PasskeySlotRecord[];
  totpSlot?: TotpSlotRecord;
  payload: {
    iv: string;
    tag: string;
    ciphertext: string;
  };
}

const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRecoveryKey(): string {
  const bytes = crypto.randomBytes(24);
  let chars = '';
  for (let i = 0; i < 24; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `SSHD-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}-${chars.slice(16, 20)}-${chars.slice(20, 24)}`;
}

export function normalizeRecoveryKey(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function combineSlotKek(secretKey: Buffer, machineBindingKey: Buffer): Buffer {
  return crypto
    .createHash('sha256')
    .update(secretKey)
    .update(machineBindingKey)
    .digest();
}

export function derivePasswordSlotKey(password: string, saltHex: string, machineBindingKey: Buffer): Buffer {
  const scryptKey = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32, SCRYPT_PARAMS);
  return combineSlotKek(scryptKey, machineBindingKey);
}

export function deriveRawSecretSlotKey(rawSecret: Buffer, machineBindingKey: Buffer): Buffer {
  return combineSlotKek(rawSecret, machineBindingKey);
}

export function wrapDekWithSecret(
  dek: Buffer,
  secretInput: string | Buffer,
  machineBindingKey: Buffer
): WrappedKeySlot {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const kek =
    typeof secretInput === 'string'
      ? derivePasswordSlotKey(secretInput, saltHex, machineBindingKey)
      : deriveRawSecretSlotKey(secretInput, machineBindingKey);

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
  cipher.setAAD(machineBindingKey);
  const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  kek.fill(0);

  return {
    salt: saltHex,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: ciphertext.toString('hex')
  };
}

export function unwrapDekWithSecret(
  slot: WrappedKeySlot,
  secretInput: string | Buffer,
  machineBindingKey: Buffer
): Buffer {
  const kek =
    typeof secretInput === 'string'
      ? derivePasswordSlotKey(secretInput, slot.salt, machineBindingKey)
      : deriveRawSecretSlotKey(secretInput, machineBindingKey);

  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      kek,
      Buffer.from(slot.iv, 'hex')
    );
    decipher.setAAD(machineBindingKey);
    decipher.setAuthTag(Buffer.from(slot.tag, 'hex'));
    const dek = Buffer.concat([
      decipher.update(Buffer.from(slot.ciphertext, 'hex')),
      decipher.final()
    ]);
    return dek;
  } finally {
    kek.fill(0);
  }
}

export function encryptVaultPayload(
  payloadJson: string,
  dek: Buffer,
  machineBindingKey: Buffer
): { iv: string; tag: string; ciphertext: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(machineBindingKey);
  const ciphertext = Buffer.concat([cipher.update(payloadJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: ciphertext.toString('hex')
  };
}

export function decryptVaultPayload(
  encrypted: { iv: string; tag: string; ciphertext: string },
  dek: Buffer,
  machineBindingKey: Buffer
): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    dek,
    Buffer.from(encrypted.iv, 'hex')
  );
  decipher.setAAD(machineBindingKey);
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'hex')),
    decipher.final()
  ]).toString('utf8');
}
