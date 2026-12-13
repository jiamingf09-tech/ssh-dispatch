import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Server as Ssh2Server } from 'ssh2';
import { probeTargetOs } from '../src/main/ssh/osProbe';
import { verifySudoCredentials } from '../src/main/ssh/sudoVerifier';
import { SshSessionManager } from '../src/main/ssh/sshSessionManager';
import type { HostConnectionStatus, SshHostConfig } from '../src/shared/types';

function createHostKeyPem(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  return privateKey;
}

interface MockSshFixture {
  port: number;
  uploadedFiles: Map<string, Buffer>;
  receivedExecs: string[];
  btopRunning: boolean;
  emitShellBroadcast: (text: string) => void;
  setRejectAuth: (reject: boolean) => void;
  dropActiveConnections: () => void;
  close: () => Promise<void>;
}

async function startMockSshServer(options: {
  osName: string;
  arch?: string;
  sudoPassword?: string;
  rejectAfterFirstConnect?: boolean;
}): Promise<MockSshFixture> {
  const hostKey = createHostKeyPem();
  const uploadedFiles = new Map<string, Buffer>();
  const receivedExecs: string[] = [];
  const activeSockets = new Set<any>();
  const activeShellStreams = new Set<any>();
  let btopInstalled = false;
  let btopRunning = false;
  let rejectAuth = false;

  const server = new Ssh2Server({ hostKeys: [hostKey] }, (client) => {
    activeSockets.add(client);
    client.on('close', () => activeSockets.delete(client));

    client.on('authentication', (ctx) => {
      if (!rejectAuth && ctx.method === 'password' && ctx.password === 'ssh-pass') {
        ctx.accept();
      } else {
        ctx.reject(['password']);
      }
    });

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();

        session.on('pty', (acceptPty) => acceptPty?.());

        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const handles = new Map<string, { path: string; chunks: Buffer[] }>();
          let handleSeq = 0;

          sftp.on('OPEN', (reqId, filename) => {
            const handle = Buffer.from(`h-${++handleSeq}`);
            handles.set(handle.toString('hex'), { path: filename, chunks: [] });
            sftp.handle(reqId, handle);
          });
          sftp.on('WRITE', (reqId, handle, _offset, data) => {
            const entry = handles.get(handle.toString('hex'));
            if (entry) entry.chunks.push(Buffer.from(data));
            sftp.status(reqId, 0);
          });
          sftp.on('CLOSE', (reqId, handle) => {
            const entry = handles.get(handle.toString('hex'));
            if (entry) {
              uploadedFiles.set(entry.path, Buffer.concat(entry.chunks));
              handles.delete(handle.toString('hex'));
            }
            sftp.status(reqId, 0);
          });
          sftp.on('STAT', (reqId) => sftp.status(reqId, 2));
          sftp.on('LSTAT', (reqId) => sftp.status(reqId, 2));
        });

        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          activeShellStreams.add(stream);
          stream.on('close', () => activeShellStreams.delete(stream));
          stream.write('user@linux:~$ ');
        });

        session.on('exec', (acceptExec, _rejectExec, info) => {
          const stream = acceptExec();
          const cmd = info.command;
          receivedExecs.push(cmd);

          let stdinBuf = '';
          let responded = false;

          const finish = (out: string, errOut: string, code: number) => {
            if (responded) return;
            responded = true;
            if (out) stream.write(out);
            if (errOut) stream.stderr.write(errOut);
            stream.exit(code);
            stream.end();
          };

          if (cmd.includes('--utf-force') && cmd.includes('btop')) {
            btopRunning = true;
            stream.write('btop-tui-frame-ok');
            return;
          }

          if (cmd.includes('sudo -S')) {
            stream.on('data', (d: Buffer) => {
              stdinBuf += d.toString('utf8');
            });
            stream.on('end', () => {
              const expected = options.sudoPassword ?? 'sudo-pass';
              if (stdinBuf.trim() === expected) {
                if (cmd.includes('install -m 0755')) {
                  btopInstalled = true;
                  finish('', '', 0);
                } else {
                  finish('0\n', '', 0);
                }
              } else {
                finish('', 'Sorry, try again.\n', 1);
              }
            });
            return;
          }

          if (cmd.includes('sudo -n')) {
            finish('', 'sudo: a password is required\n', 1);
            return;
          }

          if (cmd.includes('uname -s') && cmd.includes('MemTotal')) {
            if (options.osName !== 'Linux') {
              finish(`${options.osName}\n`, '', 0);
            } else {
              finish(
                `Linux\n${options.arch ?? 'x86_64'}\n8\n32768\nUbuntu 24.04 LTS\nNVIDIA RTX 4090\n`,
                '',
                0
              );
            }
            return;
          }

          if (cmd.includes('uname -s')) {
            finish(`${options.osName}\n${options.arch ?? 'x86_64'}\n`, '', 0);
            return;
          }

          if (cmd.includes('command -v btop')) {
            finish(btopInstalled ? '/usr/local/bin/btop\n' : '', '', 0);
            return;
          }

          if (cmd.includes('find ') && cmd.includes('-name btop')) {
            finish('/tmp/extracted/btop/bin/btop\n', '', 0);
            return;
          }

          if (cmd.includes('/proc/stat')) {
            finish('8\n22.5\n8192 32768\n0.45 0.30 0.25\n___GPU___\n0, NVIDIA RTX 4090, 15, 2048, 24576, 52\n', '', 0);
            return;
          }

          finish('', '', 0);
        });
      });
    });
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });

  return {
    port,
    uploadedFiles,
    receivedExecs,
    get btopRunning() {
      return btopRunning;
    },
    emitShellBroadcast: (text: string) => {
      for (const s of activeShellStreams) {
        s.write(text);
      }
    },
    setRejectAuth: (reject: boolean) => {
      rejectAuth = reject;
    },
    dropActiveConnections: () => {
      for (const c of activeSockets) {
        c.end();
      }
    },
    close: () =>
      new Promise((resolve) => {
        for (const c of activeSockets) {
          c.end();
        }
        server.close(() => resolve());
      })
  };
}

const fixtures: MockSshFixture[] = [];

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.close();
  }
});

describe('SSH Linux-only probe, Sudo check, Offline btop provisioning & Auto-Reconnect', () => {
  it('rejects non-Linux (Darwin/FreeBSD) hosts with bilingual warning and refuses to mount', async () => {
    const macFixture = await startMockSshServer({ osName: 'Darwin' });
    fixtures.push(macFixture);

    const probe = await probeTargetOs({
      host: '127.0.0.1',
      port: macFixture.port,
      username: 'admin',
      authMethod: 'password',
      password: 'ssh-pass'
    });

    expect(probe.allowed).toBe(false);
    expect(probe.detectedOs).toBe('Darwin');
    expect(probe.warningZh).toContain('不是 Linux');
    expect(probe.warningEn).toContain('not Linux');

    const hostConfig: SshHostConfig = {
      id: 'bad-mac',
      name: 'mac-node',
      host: '127.0.0.1',
      port: macFixture.port,
      username: 'admin',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-pass',
      detectedOs: 'Darwin',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const alerts: Array<{ level: string; messageZh: string }> = [];
    const manager = new SshSessionManager({
      getHostConfig: () => hostConfig,
      onAlert: (a) => alerts.push(a)
    });

    const status = await manager.connectHost('bad-mac');
    expect(status.state).toBe('error');
    expect(manager.isConnected('bad-mac')).toBe(false);
    expect(alerts.some((a) => a.messageZh.includes('不是 Linux'))).toBe(true);
    manager.disconnectAll();
  });

  it('verifies sudo, uploads real bundled offline btop via SFTP, starts btop PTY, and auto-reconnects on drop', async () => {
    const linuxFixture = await startMockSshServer({
      osName: 'Linux',
      arch: 'x86_64',
      sudoPassword: 'sudo-secret'
    });
    fixtures.push(linuxFixture);

    const probe = await probeTargetOs({
      host: '127.0.0.1',
      port: linuxFixture.port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass'
    });
    expect(probe.allowed).toBe(true);
    expect(probe.detectedArch).toBe('x86_64');
    expect(probe.gpuNames).toEqual(['NVIDIA RTX 4090']);

    const sudoOk = await verifySudoCredentials(
      {
        host: '127.0.0.1',
        port: linuxFixture.port,
        username: 'ubuntu',
        authMethod: 'password',
        password: 'ssh-pass'
      },
      'sudo-secret'
    );
    expect(sudoOk.valid).toBe(true);

    const hostConfig: SshHostConfig = {
      id: 'linux-1',
      name: 'linux-gpu-1',
      host: '127.0.0.1',
      port: linuxFixture.port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-secret',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const statusEvents: HostConnectionStatus[] = [];
    const btopChunks: string[] = [];

    const manager = new SshSessionManager(
      {
        getHostConfig: () => hostConfig,
        onStatus: (s) => statusEvents.push(s),
        onBtopData: (_id, d) => btopChunks.push(d)
      },
      { reconnectBackoffMs: [80, 150] }
    );

    const st = await manager.connectHost('linux-1');
    expect(st.state).toBe('connected');

    // Wait for async offline btop provisioning & launch
    await new Promise((r) => setTimeout(r, 400));

    expect(linuxFixture.uploadedFiles.size).toBe(1);
    const uploadedBuf = Array.from(linuxFixture.uploadedFiles.values())[0];
    const localBundle = await fs.readFile(
      path.resolve(process.cwd(), 'resources/btop/btop-x86_64-linux-musl.tar.gz')
    );
    expect(uploadedBuf.length).toBe(localBundle.length);
    expect(btopChunks.join('')).toContain('btop-tui-frame-ok');

    // Verify sudo password was NEVER placed on remote command line
    expect(linuxFixture.receivedExecs.some((c) => c.includes('sudo-secret'))).toBe(false);

    // Simulate unexpected drop -> must alert & auto-reconnect
    linuxFixture.dropActiveConnections();
    await new Promise((r) => setTimeout(r, 450));

    expect(statusEvents.some((s) => s.state === 'reconnecting')).toBe(true);
    expect(manager.isConnected('linux-1')).toBe(true);
    manager.disconnectAll();
  });

  it('supports manual disconnect without auto-reconnect, clears telemetry, and allows reconnecting afterwards', async () => {
    const linuxFixture = await startMockSshServer({
      osName: 'Linux',
      arch: 'x86_64',
      sudoPassword: 'sudo-secret'
    });
    fixtures.push(linuxFixture);

    const hostConfig: SshHostConfig = {
      id: 'linux-manual',
      name: 'linux-manual-node',
      host: '127.0.0.1',
      port: linuxFixture.port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-secret',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const statusEvents: HostConnectionStatus[] = [];
    const manager = new SshSessionManager(
      {
        getHostConfig: (id) => (id === 'linux-manual' ? hostConfig : undefined),
        onStatus: (s) => statusEvents.push(s)
      },
      { reconnectBackoffMs: [50, 100] }
    );

    const connected = await manager.connectHost('linux-manual');
    expect(connected.state).toBe('connected');
    await expect
      .poll(() => manager.getTelemetry('linux-manual'), { timeout: 1000 })
      .toBeDefined();

    // Disconnect manually
    manager.disconnectHost('linux-manual');
    const stAfter = manager.getStatus('linux-manual');
    expect(stAfter?.state).toBe('disconnected');
    expect(stAfter?.messageEn).toBe('Disconnected manually');
    expect(manager.getTelemetry('linux-manual')).toBeUndefined();
    expect(manager.isConnected('linux-manual')).toBe(false);

    // Wait past reconnect backoff to ensure manual disconnect does NOT trigger auto-reconnect
    statusEvents.length = 0;
    await new Promise((r) => setTimeout(r, 200));
    expect(manager.isConnected('linux-manual')).toBe(false);
    expect(statusEvents.some((s) => s.state === 'reconnecting')).toBe(false);

    // Reconnect on demand
    const reconnected = await manager.connectHost('linux-manual');
    expect(reconnected.state).toBe('connected');
    expect(manager.isConnected('linux-manual')).toBe(true);
    manager.disconnectAll();
  });

  it('handles disconnectHost cleanly when no active session exists yet for a configured host', () => {
    const hostConfig: SshHostConfig = {
      id: 'unconnected-host',
      name: 'cold-node',
      host: '127.0.0.1',
      port: 22,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-secret',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const emitted: HostConnectionStatus[] = [];
    const manager = new SshSessionManager({
      getHostConfig: (id) => (id === 'unconnected-host' ? hostConfig : undefined),
      onStatus: (s) => emitted.push(s)
    });

    manager.disconnectHost('unconnected-host');
    const st = manager.getStatus('unconnected-host');
    expect(st?.state).toBe('disconnected');
    expect(st?.messageEn).toBe('Disconnected manually');
    expect(emitted.at(-1)?.state).toBe('disconnected');
  });

  it('detects Linux power-off broadcast, stops auto-reconnect cleanly, and notifies persistence hook', async () => {
    const linuxFixture = await startMockSshServer({
      osName: 'Linux',
      arch: 'x86_64',
      sudoPassword: 'sudo-secret'
    });
    fixtures.push(linuxFixture);

    const hostConfig: SshHostConfig = {
      id: 'linux-poweroff',
      name: 'jiaming-linux',
      host: '127.0.0.1',
      port: linuxFixture.port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-secret',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const alerts: Array<{ level: string; messageZh: string; messageEn: string }> = [];
    const statusEvents: HostConnectionStatus[] = [];
    const autoDisconnected: Array<{ hostId: string; reason: string }> = [];

    const manager = new SshSessionManager(
      {
        getHostConfig: (id) => (id === 'linux-poweroff' ? hostConfig : undefined),
        onStatus: (s) => statusEvents.push(s),
        onAlert: (a) => alerts.push(a),
        onHostAutoDisconnected: (hostId, reason) => autoDisconnected.push({ hostId, reason })
      },
      { reconnectBackoffMs: [40, 80], powerOffGraceMs: 40 }
    );

    const connected = await manager.connectHost('linux-poweroff');
    expect(connected.state).toBe('connected');
    await expect
      .poll(() => manager.getTelemetry('linux-poweroff'), { timeout: 1000 })
      .toBeDefined();

    // User executes sudo poweroff and remote broadcasts wall shutdown notice before dropping socket
    manager.writeTerminal('linux-poweroff', 'sudo poweroff\r');
    linuxFixture.emitShellBroadcast(
      '\r\nBroadcast message from root@jiaming on pts/2:\r\n\r\nThe system will power off now!\r\n'
    );
    await new Promise((r) => setTimeout(r, 80));
    linuxFixture.dropActiveConnections();
    await new Promise((r) => setTimeout(r, 180));

    const st = manager.getStatus('linux-poweroff');
    expect(st?.state).toBe('disconnected');
    expect(st?.messageEn).toContain('power-off');
    expect(manager.getTelemetry('linux-poweroff')).toBeUndefined();
    expect(manager.isConnected('linux-poweroff')).toBe(false);
    expect(autoDisconnected).toEqual([{ hostId: 'linux-poweroff', reason: 'powered_off' }]);
    expect(statusEvents.some((s) => s.state === 'reconnecting')).toBe(false);
    expect(alerts.some((a) => a.level === 'warn')).toBe(false);
    expect(alerts.some((a) => a.level === 'info' && a.messageZh.includes('关机'))).toBe(true);
    manager.disconnectAll();
  });

  it('caps auto-reconnect attempts on unreachable drops instead of looping forever', async () => {
    const linuxFixture = await startMockSshServer({
      osName: 'Linux',
      arch: 'x86_64',
      sudoPassword: 'sudo-secret'
    });
    fixtures.push(linuxFixture);

    const hostConfig: SshHostConfig = {
      id: 'linux-cap',
      name: 'cap-node',
      host: '127.0.0.1',
      port: linuxFixture.port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'ssh-pass',
      sudoPassword: 'sudo-secret',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      createdAt: new Date().toISOString()
    };

    const manager = new SshSessionManager(
      {
        getHostConfig: (id) => (id === 'linux-cap' ? hostConfig : undefined)
      },
      { reconnectBackoffMs: [30, 30], maxReconnectAttempts: 2 }
    );

    const st = await manager.connectHost('linux-cap');
    expect(st.state).toBe('connected');

    // Make future reconnects fail, then drop socket
    linuxFixture.setRejectAuth(true);
    linuxFixture.dropActiveConnections();

    await expect
      .poll(() => manager.getStatus('linux-cap')?.state, { timeout: 2000 })
      .toBe('disconnected');

    const finalStatus = manager.getStatus('linux-cap');
    expect(finalStatus?.reconnectAttempt).toBe(2);
    expect(finalStatus?.messageEn).toContain('Auto-reconnect limit reached');
    manager.disconnectAll();
  });
});
