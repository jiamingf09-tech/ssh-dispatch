import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { Server as Ssh2Server } from 'ssh2';
import { classifyCommand } from '../src/main/scheduler/commandClassifier';
import { SshSessionManager } from '../src/main/ssh/sshSessionManager';
import { SlurmScheduler } from '../src/main/scheduler/slurmScheduler';
import type { PublicHostInfo, SshHostConfig } from '../src/shared/types';

function createHostKeyPem(): string {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey;
}

describe('Two-Tier Command Classifier & GPU-less Server Mismatch Guard', () => {
  const serversToClose: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      await serversToClose.pop()!();
    }
  });

  it('fast-passes Tier-1 query commands and intercepts Tier-2 compute commands', () => {
    for (const cmd of ['ls -la', 'pwd', 'nvidia-smi', 'git status', 'cat config.yaml', 'df -h']) {
      const res = classifyCommand(cmd);
      expect(res.tier).toBe('query');
      expect(res.fastPass).toBe(true);
    }

    for (const cmd of [
      'python train.py --epochs 50',
      'torchrun --nproc_per_node=4 train.py',
      'cargo build --release',
      'cd /workspace && python3 eval.py',
      'bash run.sh'
    ]) {
      const res = classifyCommand(cmd);
      expect(res.tier).toBe('compute');
      expect(res.fastPass).toBe(false);
    }
  });

  it('handles both Branch A (explicit server GPU error) and Branch B (silent GPU-less hang killed + bilingual report)', async () => {
    let killedByGuard = false;
    const hostKey = createHostKeyPem();

    const server = new Ssh2Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => ctx.accept());
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (acceptPty) => acceptPty?.());
          session.on('shell', (acceptShell) => {
            const s = acceptShell();
            s.write('$ ');
          });
          session.on('exec', (acceptExec, _rej, info) => {
            const stream = acceptExec();
            const cmd = info.command;

            if (cmd.includes('uname -s')) {
              stream.write('Linux\nx86_64\n');
              stream.exit(0);
              stream.end();
              return;
            }
            if (cmd.includes('sudo -n') || cmd.includes('sudo -S') || cmd.includes('command -v btop')) {
              stream.write('/usr/local/bin/btop\n');
              stream.exit(0);
              stream.end();
              return;
            }
            if (cmd.includes('/proc/stat')) {
              // Report 0 GPUs!
              stream.write('8\n10.0\n2048 16384\n0.10 0.10 0.10\n___GPU___\n');
              stream.exit(0);
              stream.end();
              return;
            }
            if (cmd.includes('kill -TERM')) {
              killedByGuard = true;
              stream.exit(0);
              stream.end();
              return;
            }

            // Branch A: Explicit CUDA error
            if (cmd.includes('explicit_fail_gpu.py')) {
              stream.write('__SSHD_PGID__:4242\n');
              stream.stderr.write('RuntimeError: Found no NVIDIA driver on your system\n');
              stream.exit(1);
              stream.end();
              return;
            }

            // Branch B: Silently swallows missing GPU and stays running
            if (cmd.includes('silent_swallow_gpu.py')) {
              stream.write('__SSHD_PGID__:5353\n');
              stream.write('Initializing trainer...\n');
              stream.on('signal', () => {
                killedByGuard = true;
                stream.exit(143);
                stream.end();
              });
              return;
            }

            stream.exit(0);
            stream.end();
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
    serversToClose.push(() => new Promise((res) => server.close(() => res())));

    const hostCfg: SshHostConfig = {
      id: 'cpu-only-1',
      name: 'cpu-node',
      host: '127.0.0.1',
      port,
      username: 'ubuntu',
      authMethod: 'password',
      password: 'x',
      sudoPassword: 'x',
      detectedOs: 'Linux',
      detectedArch: 'x86_64',
      gpuNames: [],
      createdAt: new Date().toISOString()
    };

    const publicHost: PublicHostInfo = {
      ...hostCfg,
      hasSudoPassword: true,
      smartIntercept: true,
      autoConnect: true
    };

    const sessionMgr = new SshSessionManager({
      getHostConfig: (id) => (id === 'cpu-only-1' ? hostCfg : undefined)
    });
    const connSt = await sessionMgr.connectHost('cpu-only-1');
    expect(connSt.state).toBe('connected');

    const scheduler = new SlurmScheduler(
      {
        listHosts: () => [publicHost],
        getConnectedHostIds: () => sessionMgr.getConnectedHostIds(),
        getTelemetry: (id) => sessionMgr.getTelemetry(id),
        getAllTelemetry: () => sessionMgr.getAllTelemetry(),
        getActiveLlmConfig: () => undefined, // use deterministic GPU heuristic
        execCommand: (id, cmd, opts) => sessionMgr.execCommand(id, cmd, opts),
        readRemoteFileHead: (id, f, n) => sessionMgr.readRemoteFileHead(id, f, n)
      },
      { probeTimeoutMs: 350 }
    );

    // Branch A test
    const jobA = await scheduler.submitCommand({
      requestedNode: 'cpu-only-1',
      command: 'torchrun explicit_fail_gpu.py',
      source: 'http_api',
      wait: true
    });
    expect(jobA.status).toBe('terminated_gpu_mismatch');
    expect(jobA.bilingualReportZh).toContain('无可用 GPU');
    expect(jobA.bilingualReportZh).toContain('Found no NVIDIA driver');
    expect(jobA.bilingualReportEn).toContain('no available GPU');
    expect(jobA.bilingualReportEn).toContain('Found no NVIDIA driver');

    // Branch B test
    killedByGuard = false;
    const jobB = await scheduler.submitCommand({
      requestedNode: 'cpu-only-1',
      command: 'torchrun silent_swallow_gpu.py',
      source: 'mcp',
      wait: true
    });
    expect(jobB.status).toBe('terminated_gpu_mismatch');
    expect(killedByGuard).toBe(true);
    expect(jobB.bilingualReportZh).toContain('无 GPU');
    expect(jobB.bilingualReportZh).toContain('已终止任务');
    expect(jobB.bilingualReportZh).toContain('Initializing trainer');
    expect(jobB.bilingualReportEn).toContain('has no GPU');
    expect(jobB.bilingualReportEn).toContain('did not report an error');
    expect(jobB.bilingualReportEn).toContain('terminated the task');

    scheduler.dispose();
    sessionMgr.disconnectAll();
  });
});
