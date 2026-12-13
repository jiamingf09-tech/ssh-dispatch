import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { VaultService } from '../src/main/security/vaultService';
import { PasskeyLoopbackServer } from '../src/main/security/passkeyLoopback';
import { checkSystemSshHosts, discoverSystemSshHosts } from '../src/main/ssh/systemSshConfig';
import {
  detectPowerBroadcast,
  detectPowerCommand,
  extractShellPromptCommand,
  shouldFastPassTerminalCommand
} from '../src/shared/terminalRules';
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sshd-sys-ssh-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('System ~/.ssh/config Discovery, Incremental Prompting & Passkey Callback Fix', () => {
  it('parses ~/.ssh/config + Include files + Host * defaults, skips wildcards/Git hosts, and resolves IdentityFile', async () => {
    const homeDir = await makeTempDir();
    const sshDir = path.join(homeDir, '.ssh');
    const confD = path.join(sshDir, 'config.d');
    await fs.mkdir(confD, { recursive: true });

    const keyPath = path.join(sshDir, 'id_ed25519');
    await fs.writeFile(keyPath, 'DUMMY-PRIVATE-KEY', 'utf8');

    await fs.writeFile(
      path.join(sshDir, 'config'),
      [
        'Include config.d/*.conf',
        '',
        'Host *',
        '  User ubuntu',
        '  Port 2222',
        '',
        'Host github.com',
        '  HostName github.com',
        '  User git',
        '',
        'Host *.internal',
        '  User ops',
        '',
        'Host gpu-box-1',
        '  HostName 10.10.0.11',
        '  IdentityFile ~/.ssh/id_ed25519'
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(confD, 'cluster.conf'),
      [
        'Host cpu-box-2',
        '  HostName 10.10.0.12',
        '  User root',
        '  Port 2200'
      ].join('\n'),
      'utf8'
    );

    const discovered = await discoverSystemSshHosts({
      sshDir,
      homeDir,
      defaultUser: 'noir'
    });

    expect(discovered.map((d) => d.alias)).toEqual(['cpu-box-2', 'gpu-box-1']);

    const cpu = discovered.find((d) => d.alias === 'cpu-box-2')!;
    expect(cpu.host).toBe('10.10.0.12');
    expect(cpu.username).toBe('root');
    expect(cpu.port).toBe(2200);
    expect(cpu.identityFile).toBe(keyPath);

    const gpu = discovered.find((d) => d.alias === 'gpu-box-1')!;
    expect(gpu.host).toBe('10.10.0.11');
    expect(gpu.username).toBe('ubuntu');
    expect(gpu.port).toBe(2222);
    expect(gpu.identityFile).toBe(keyPath);
  });

  it('prompts on first check, stays silent after dismissal, and prompts again ONLY when a new host is added', async () => {
    const rootDir = await makeTempDir();
    const sshDir = path.join(rootDir, '.ssh');
    const vaultDir = path.join(rootDir, 'vault');
    await fs.mkdir(sshDir, { recursive: true });

    const configPath = path.join(sshDir, 'config');
    await fs.writeFile(
      configPath,
      ['Host node-a', '  HostName 10.0.0.1', '  User ubuntu'].join('\n'),
      'utf8'
    );

    const vault = new VaultService({
      dataDir: vaultDir,
      hardwareUuid: 'HW-SYS-SSH-01',
      safeStorage: createMemorySafeStorage()
    });
    await vault.initialize('MasterPass!2026');

    // 1. First-time check -> shouldAutoPrompt = true ('first_time')
    const first = await checkSystemSshHosts({
      mountedHosts: vault.listPublicHosts(),
      promptState: vault.getSystemSshPromptState(),
      sshDir,
      homeDir: rootDir,
      defaultUser: 'ubuntu'
    });
    expect(first.shouldAutoPrompt).toBe(true);
    expect(first.promptReason).toBe('first_time');
    expect(first.candidates).toHaveLength(1);
    expect(first.candidates[0].isNew).toBe(true);

    // 2. Dismiss / acknowledge -> subsequent check with unchanged config should NOT auto-prompt
    await vault.acknowledgeSystemSshHosts(first.candidates.map((c) => c.configKey));
    const second = await checkSystemSshHosts({
      mountedHosts: vault.listPublicHosts(),
      promptState: vault.getSystemSshPromptState(),
      sshDir,
      homeDir: rootDir,
      defaultUser: 'ubuntu'
    });
    expect(second.shouldAutoPrompt).toBe(false);
    expect(second.promptReason).toBe('none');
    expect(second.candidates).toHaveLength(1); // still available manually!
    expect(second.candidates[0].isNew).toBe(false);

    // 3. Append a new host -> shouldAutoPrompt = true ('new_added'), ONLY node-b marked isNew
    await fs.appendFile(
      configPath,
      '\n\nHost node-b\n  HostName 10.0.0.2\n  User root\n',
      'utf8'
    );
    const third = await checkSystemSshHosts({
      mountedHosts: vault.listPublicHosts(),
      promptState: vault.getSystemSshPromptState(),
      sshDir,
      homeDir: rootDir,
      defaultUser: 'ubuntu'
    });
    expect(third.shouldAutoPrompt).toBe(true);
    expect(third.promptReason).toBe('new_added');
    expect(third.candidates.find((c) => c.alias === 'node-a')?.isNew).toBe(false);
    expect(third.candidates.find((c) => c.alias === 'node-b')?.isNew).toBe(true);
  });

  it('passkey loopback ceremony HTML does not navigate to custom ssh-dispatch:// URL', async () => {
    const loopback = new PasskeyLoopbackServer({
      listCredentials: () => [],
      onRegistered: async () => undefined,
      onAuthenticated: async () => undefined
    });
    const port = await loopback.start(0);
    try {
      const { url } = loopback.createCeremonyTicket({
        mode: 'authenticate',
        authPurpose: 'admin'
      });
      const res = await fetch(url);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).not.toContain('ssh-dispatch://');
      expect(html).toContain('Synced back to SSH-Dispatch');
      expect(port).toBeGreaterThan(0);
    } finally {
      await loopback.stop();
    }
  });

  it('fast-passes sudo poweroff/reboot/vim/tmux and ignores password/continuation prompts in Pi Smart Intercept', () => {
    expect(extractShellPromptCommand('[sudo] password for jiaming:')).toBe('');
    expect(extractShellPromptCommand('Password:')).toBe('');
    expect(extractShellPromptCommand('> ')).toBe('');
    expect(extractShellPromptCommand('> some continuation line')).toBe('');
    expect(extractShellPromptCommand('Continue? [Y/n]')).toBe('');

    const powerCmd = extractShellPromptCommand('(base) jiaming@jiaming:~$ sudo poweroff');
    expect(powerCmd).toBe('sudo poweroff');
    expect(shouldFastPassTerminalCommand(powerCmd)).toBe(true);
    expect(shouldFastPassTerminalCommand('sudo reboot')).toBe(true);
    expect(shouldFastPassTerminalCommand('sudo shutdown -h now')).toBe(true);
    expect(shouldFastPassTerminalCommand('sudo systemctl poweroff')).toBe(true);
    expect(shouldFastPassTerminalCommand('vim train.py')).toBe(true);
    expect(shouldFastPassTerminalCommand('tmux attach -t work')).toBe(true);
    expect(shouldFastPassTerminalCommand('conda activate pt')).toBe(true);

    // Heavy compute commands still go through Pi Slurm scheduler
    const trainCmd = extractShellPromptCommand('(base) jiaming@jiaming:~$ python3 train.py --gpu');
    expect(trainCmd).toBe('python3 train.py --gpu');
    expect(shouldFastPassTerminalCommand(trainCmd)).toBe(false);

    expect(detectPowerCommand('sudo poweroff')).toBe('poweroff');
    expect(detectPowerCommand('sudo shutdown -h now')).toBe('poweroff');
    expect(detectPowerCommand('sudo shutdown -r now')).toBe('reboot');
    expect(detectPowerCommand('sudo shutdown -c')).toBe('cancel_shutdown');
    expect(detectPowerCommand('systemctl reboot')).toBe('reboot');
    expect(
      detectPowerBroadcast('\x1b[1mBroadcast message from root@jiaming:\r\nThe system will power off now!\x1b[0m')
    ).toBe('poweroff');
    expect(detectPowerBroadcast('The system will reboot now!')).toBe('reboot');
  });

  it('persists manual/powered_off autoConnect=false across Vault lock/unlock & restart', async () => {
    const vaultDir = await makeTempDir();
    const safeStorage = createMemorySafeStorage();

    const vault1 = new VaultService({
      dataDir: vaultDir,
      hardwareUuid: 'HW-PERSIST-DISCONNECT-01',
      safeStorage
    });
    await vault1.initialize('MasterPass!2026');
    const saved = await vault1.addOrUpdateHost({
      id: 'host-persist-1',
      name: 'jiaming-linux',
      host: '100.111.58.31',
      port: 22,
      username: 'jiaming',
      authMethod: 'privateKey',
      privateKey: 'KEY',
      sudoPassword: 'sudo',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    });
    expect(saved.autoConnect).toBe(true);

    await vault1.setHostAutoConnect('host-persist-1', false, 'manual');
    vault1.lock();

    // Simulate closing/reopening app with a brand-new VaultService instance
    const vault2 = new VaultService({
      dataDir: vaultDir,
      hardwareUuid: 'HW-PERSIST-DISCONNECT-01',
      safeStorage
    });
    await vault2.loadMetadata();
    await vault2.unlockWithPassword('MasterPass!2026');

    const reloaded = vault2.listPublicHosts().find((h) => h.id === 'host-persist-1');
    expect(reloaded?.autoConnect).toBe(false);
    expect(reloaded?.disconnectedReason).toBe('manual');

    await vault2.setHostAutoConnect('host-persist-1', true);
    expect(vault2.listPublicHosts().find((h) => h.id === 'host-persist-1')?.autoConnect).toBe(true);
  });
});
