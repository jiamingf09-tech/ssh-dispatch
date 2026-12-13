import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export function createElectronSafeStorageAdapter(): SafeStorageAdapter {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron');
    if (electron?.safeStorage) {
      return {
        isEncryptionAvailable: () => electron.safeStorage.isEncryptionAvailable(),
        encryptString: (plainText: string) => electron.safeStorage.encryptString(plainText),
        decryptString: (encrypted: Buffer) => electron.safeStorage.decryptString(encrypted)
      };
    }
  } catch {
    // Running outside Electron (e.g. Vitest / CLI)
  }

  // Fallback software seal bound to user/host entropy when safeStorage is absent
  const fallbackKey = crypto
    .createHash('sha256')
    .update(`ssh-dispatch-fallback:${os.hostname()}:${os.userInfo().username}`)
    .digest();

  return {
    isEncryptionAvailable: () => false,
    encryptString: (plainText: string) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', fallbackKey, iv);
      const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([Buffer.from('FB01'), iv, tag, enc]);
    },
    decryptString: (encrypted: Buffer) => {
      const magic = encrypted.subarray(0, 4).toString('utf8');
      if (magic !== 'FB01') {
        throw new Error('Invalid fallback safeStorage blob');
      }
      const iv = encrypted.subarray(4, 16);
      const tag = encrypted.subarray(16, 32);
      const enc = encrypted.subarray(32);
      const decipher = crypto.createDecipheriv('aes-256-gcm', fallbackKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    }
  };
}

export function readMachineHardwareUuid(): string {
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 3000
      });
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (match?.[1]) {
        return match[1].trim();
      }
    } catch {
      // Fallback below
    }
  }
  return `${os.platform()}:${os.hostname()}:${os.userInfo().username}`;
}

export class MachineKeyProvider {
  private readonly seedFilePath: string;
  private readonly hardwareUuid: string;
  private readonly safeStorage: SafeStorageAdapter;
  private cachedKey: Buffer | null = null;

  constructor(options: {
    dataDir: string;
    hardwareUuid?: string;
    safeStorage?: SafeStorageAdapter;
  }) {
    this.seedFilePath = path.join(options.dataDir, 'machine-seed.bin');
    this.hardwareUuid = options.hardwareUuid ?? readMachineHardwareUuid();
    this.safeStorage = options.safeStorage ?? createElectronSafeStorageAdapter();
  }

  getHardwareUuidShort(): string {
    return crypto.createHash('sha256').update(this.hardwareUuid).digest('hex').slice(0, 12).toUpperCase();
  }

  sealSecret(plainText: string): string {
    if (this.safeStorage.isEncryptionAvailable()) {
      return `ss:${this.safeStorage.encryptString(plainText).toString('base64')}`;
    }
    return `fb:${this.safeStorage.encryptString(plainText).toString('base64')}`;
  }

  unsealSecret(sealed: string): string {
    const colonIdx = sealed.indexOf(':');
    const raw = colonIdx >= 0 ? sealed.slice(colonIdx + 1) : sealed;
    const buf = Buffer.from(raw, 'base64');
    return this.safeStorage.decryptString(buf);
  }

  async getMachineBindingKey(): Promise<Buffer> {
    if (this.cachedKey) {
      return this.cachedKey;
    }

    await fs.mkdir(path.dirname(this.seedFilePath), { recursive: true });
    let seedHex: string;

    try {
      const raw = await fs.readFile(this.seedFilePath, 'utf8');
      seedHex = this.unsealSecret(raw.trim());
    } catch {
      seedHex = crypto.randomBytes(32).toString('hex');
      const sealed = this.sealSecret(seedHex);
      await fs.writeFile(this.seedFilePath, sealed, { mode: 0o600 });
    }

    const derived = crypto.hkdfSync(
      'sha256',
      Buffer.from(seedHex, 'hex'),
      Buffer.from(this.hardwareUuid, 'utf8'),
      Buffer.from('ssh-dispatch-machine-v1', 'utf8'),
      32
    );
    this.cachedKey = Buffer.from(derived);
    return this.cachedKey;
  }
}
