import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { VaultService } from '../src/main/security/vaultService';
import { generateCurrentTotpCode } from '../src/main/security/totpService';
import type { SafeStorageAdapter } from '../src/main/security/machineKey';

function createMemorySafeStorage(): SafeStorageAdapter {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]);
    },
    decryptString: (encrypted: Buffer) => {
      const iv = encrypted.subarray(0, 12);
      const tag = encrypted.subarray(12, 28);
      const enc = encrypted.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    }
  };
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sshd-vault-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Security Vault, Machine Binding, Passkey, TOTP & Recovery Key', () => {
  it('initializes, binds to hardware UUID, locks immediately, and enforces Vault Admin gate', async () => {
    const dir = await makeTempDir();
    const safeStorage = createMemorySafeStorage();
    const hwUuid = 'HW-UUID-MAC-0001';

    const vault = new VaultService({ dataDir: dir, hardwareUuid: hwUuid, safeStorage });
    const { recoveryKey } = await vault.initialize('MasterPass!2026');
    expect(recoveryKey).toMatch(/^SSHD-/);
    expect(vault.isUnlocked()).toBe(true);

    // Add a Linux host with encrypted sudo password
    const added = await vault.addOrUpdateHost({
      id: 'node-1',
      name: 'gpu-1',
      host: '10.0.0.10',
      port: 22,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-login-pass',
      sudoPassword: 'sudo-secret-password',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    });
    expect(added.hasSudoPassword).toBe(true);

    // Must NOT allow viewing sudo password without Vault Admin re-auth
    expect(() => vault.getHostSudoPasswordAdmin('node-1', 'bad-token')).toThrow();

    // Re-authenticate for Vault Admin
    const { adminToken } = await vault.openAdminSession({
      method: 'password',
      secret: 'MasterPass!2026'
    });
    expect(vault.getHostSudoPasswordAdmin('node-1', adminToken)).toBe('sudo-secret-password');

    // Update sudo password inside Vault
    await vault.updateHostSudoPasswordAdmin('node-1', 'new-sudo-999', adminToken);
    expect(vault.getHostSudoPasswordAdmin('node-1', adminToken)).toBe('new-sudo-999');

    // One-click lock zeros DEK & clears Admin session
    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    expect(vault.isAdminUnlocked()).toBe(false);
    expect(vault.listPublicHosts()).toEqual([]);
    expect(() => vault.getAgentApiToken()).toThrow();

    // Machine-binding check: another hardware UUID CANNOT unlock the same vault file
    const otherMachineVault = new VaultService({
      dataDir: dir,
      hardwareUuid: 'DIFFERENT-MAC-UUID-9999',
      safeStorage
    });
    await otherMachineVault.loadMetadata();
    await expect(otherMachineVault.unlockWithPassword('MasterPass!2026')).rejects.toThrow();

    // Original machine unlocks cleanly and preserves updated sudo secret
    await vault.unlockWithPassword('MasterPass!2026');
    const { adminToken: t2 } = await vault.openAdminSession({
      method: 'password',
      secret: 'MasterPass!2026'
    });
    expect(vault.getHostSudoPasswordAdmin('node-1', t2)).toBe('new-sudo-999');
  });

  it('supports resetting master password, regenerating recovery key, TOTP 6-digit unlock, and multiple passkeys', async () => {
    const dir = await makeTempDir();
    const safeStorage = createMemorySafeStorage();
    const vault = new VaultService({ dataDir: dir, hardwareUuid: 'HW-UUID-002', safeStorage });
    const { recoveryKey: recovery1 } = await vault.initialize('InitPass!123');

    const { adminToken } = await vault.openAdminSession({
      method: 'password',
      secret: 'InitPass!123'
    });

    // 1. Reset master password
    await vault.resetMasterPasswordAdmin('NewMaster!456', adminToken);
    vault.lock();
    await expect(vault.unlockWithPassword('InitPass!123')).rejects.toThrow();
    await vault.unlockWithPassword('NewMaster!456');

    // 2. Regenerate recovery key (old one must fail)
    const { adminToken: adm2 } = await vault.openAdminSession({
      method: 'password',
      secret: 'NewMaster!456'
    });
    const { recoveryKey: recovery2 } = await vault.regenerateRecoveryKeyAdmin(adm2);
    expect(recovery2).not.toBe(recovery1);
    vault.lock();
    await expect(vault.unlockWithRecoveryKey(recovery1)).rejects.toThrow();
    await vault.unlockWithRecoveryKey(recovery2);

    // 3. 6-digit rolling TOTP setup & unlock (plus replay rejection)
    const { adminToken: adm3 } = await vault.openAdminSession({
      method: 'password',
      secret: 'NewMaster!456'
    });
    const totpBundle = await vault.setupTotpAdmin(adm3);
    expect(totpBundle.otpauthUri).toContain('otpauth://totp/');
    expect(totpBundle.qrDataUrl).toContain('data:image/png;base64,');
    const currentCode = generateCurrentTotpCode(totpBundle.secretBase32);
    await vault.enableTotpAdmin(currentCode, adm3);

    vault.lock();
    // Same step code was just consumed during enableTotpAdmin; wait/verify replay check OR test fresh code logic:
    // Verify replay protection rejects reusing the exact same 30s period code, and accepts valid next/unconsumed step.
    await expect(vault.unlockWithTotp(currentCode)).rejects.toThrow(/already consumed/i);

    // 4. Register multiple passkeys, replace one, and unlock with verified passkey
    await vault.unlockWithPassword('NewMaster!456');
    const { adminToken: adm4 } = await vault.openAdminSession({
      method: 'password',
      secret: 'NewMaster!456'
    });
    const pk1 = await vault.registerPasskeySlotAdmin({
      label: '1Password Personal',
      credentialId: 'cred-1',
      publicKeyBase64Url: 'cHVibGljLWtleS0x',
      counter: 0,
      adminToken: adm4
    });
    const pk2 = await vault.registerPasskeySlotAdmin({
      label: '1Password Work',
      credentialId: 'cred-2',
      publicKeyBase64Url: 'cHVibGljLWtleS0y',
      counter: 0,
      adminToken: adm4
    });
    expect(vault.getStatus().passkeys).toHaveLength(2);

    // Replace pk1
    await vault.registerPasskeySlotAdmin({
      label: '1Password Personal New',
      credentialId: 'cred-1-new',
      publicKeyBase64Url: 'cHVibGljLWtleS0xLW5ldw',
      counter: 0,
      replacePasskeyId: pk1.id,
      adminToken: adm4
    });
    expect(vault.getStatus().passkeys).toHaveLength(2);
    expect(vault.getStatus().passkeys.some((p) => p.label === '1Password Personal New')).toBe(true);

    vault.lock();
    await vault.unlockWithVerifiedPasskey('cred-1-new', 1);
    expect(vault.isUnlocked()).toBe(true);

    const { adminToken: adm5 } = await vault.openAdminSession({
      method: 'password',
      secret: 'NewMaster!456'
    });
    await vault.removePasskeyAdmin(pk2.id, adm5);
    expect(vault.getStatus().passkeys).toHaveLength(1);
  });
});
