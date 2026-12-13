import crypto from 'node:crypto';
import { Server as Ssh2Server, utils as ssh2Utils, type AuthContext, type ServerChannel } from 'ssh2';
import type { SshAuthorizedKeyEntry } from '../../shared/types';
import type { SlurmScheduler } from '../scheduler/slurmScheduler';

export interface SshProxyDeps {
  isVaultUnlocked: () => boolean;
  getAgentToken: () => string;
  getHostKeyPem: () => string;
  getAuthorizedKeys: () => SshAuthorizedKeyEntry[];
  scheduler: SlurmScheduler;
}

export class SshProxyServer {
  private server: Ssh2Server | null = null;
  private port = 2222;
  private readonly deps: SshProxyDeps;

  constructor(deps: SshProxyDeps) {
    this.deps = deps;
  }

  getPort(): number {
    return this.port;
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  async start(preferredPort = 2222): Promise<number> {
    await this.stop();
    if (!this.deps.isVaultUnlocked()) {
      throw new Error('Cannot start SSH proxy while vault is locked');
    }
    const hostKeyPem = this.deps.getHostKeyPem();

    return new Promise((resolve, reject) => {
      const srv = new Ssh2Server({ hostKeys: [hostKeyPem] }, (client) => {
        let username = 'auto';

        client.on('authentication', (ctx: AuthContext) => {
          username = ctx.username || 'auto';
          if (!this.deps.isVaultUnlocked()) {
            ctx.reject();
            return;
          }

          if (ctx.method === 'password') {
            if (ctx.password === this.deps.getAgentToken()) {
              ctx.accept();
            } else {
              ctx.reject(['password', 'publickey']);
            }
            return;
          }

          if (ctx.method === 'publickey') {
            const entries = this.deps.getAuthorizedKeys();
            for (const entry of entries) {
              const parsed = ssh2Utils.parseKey(entry.publicKey);
              if (!parsed || parsed instanceof Error || Array.isArray(parsed)) continue;
              const pubSsh = parsed.getPublicSSH();
              if (
                ctx.key.algo === parsed.type &&
                ctx.key.data.length === pubSsh.length &&
                crypto.timingSafeEqual(ctx.key.data, pubSsh)
              ) {
                if (ctx.signature && ctx.blob) {
                  const ok = parsed.verify(ctx.blob, ctx.signature);
                  if (ok === true) {
                    ctx.accept();
                    return;
                  }
                } else if (!ctx.signature) {
                  ctx.accept();
                  return;
                }
              }
            }
            ctx.reject(['publickey', 'password']);
            return;
          }

          ctx.reject(['publickey', 'password']);
        });

        client.on('ready', () => {
          client.on('session', (accept) => {
            const session = accept();

            session.on('pty', (acceptPty) => {
              acceptPty?.();
            });

            session.on('exec', (acceptExec, _rejectExec, info) => {
              const stream = acceptExec();
              void this.runProxyCommand(stream, username, info.command);
            });

            session.on('shell', (acceptShell) => {
              const stream = acceptShell();
              this.handleInteractiveProxyShell(stream, username);
            });
          });
        });

        client.on('error', () => {
          // ignore client socket disconnects
        });
      });

      srv.once('error', reject);
      srv.listen(preferredPort, '127.0.0.1', () => {
        this.server = srv;
        const addr = srv.address();
        this.port = typeof addr === 'object' && addr ? addr.port : preferredPort;
        resolve(this.port);
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
    this.server = null;
  }

  private async runProxyCommand(
    stream: ServerChannel,
    targetNode: string,
    command: string
  ): Promise<void> {
    try {
      const job = await this.deps.scheduler.submitCommand({
        command,
        requestedNode: targetNode || 'auto',
        source: 'ssh_proxy',
        wait: true,
        onStdout: (chunk) => {
          if (stream.writable) stream.write(chunk);
        },
        onStderr: (chunk) => {
          if (stream.writable) stream.stderr.write(chunk);
        }
      });

      if (job.status === 'terminated_gpu_mismatch') {
        stream.stderr.write(`\n${job.stderr}\n`);
      } else if (job.tier === 'compute' && job.bilingualReportZh) {
        stream.stderr.write(
          `\n[SSH-Dispatch Pi Slurm (${job.resolvedNodeName || job.resolvedNodeId})]\n` +
            `${job.bilingualReportZh}\n${job.bilingualReportEn}\n`
        );
      }

      stream.exit(job.exitCode ?? 0);
      stream.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stream.stderr.write(`[SSH-Dispatch Proxy Error] ${msg}\n`);
      stream.exit(1);
      stream.end();
    }
  }

  private handleInteractiveProxyShell(stream: ServerChannel, targetNode: string): void {
    const prompt = () => {
      stream.write(`\r\nssh-dispatch(${targetNode})> `);
    };
    stream.write(
      `Connected to SSH-Dispatch Local Scheduler Proxy (target=${targetNode}).\r\n` +
        `All compute commands are analyzed by Pi Agent Slurm Scheduler. Type "exit" to quit.\r\n`
    );
    prompt();

    let buffer = '';
    stream.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') {
          const cmd = buffer.trim();
          buffer = '';
          stream.write('\r\n');
          if (!cmd) {
            prompt();
            continue;
          }
          if (cmd === 'exit' || cmd === 'quit') {
            stream.exit(0);
            stream.end();
            return;
          }
          void this.deps.scheduler
            .submitCommand({
              command: cmd,
              requestedNode: targetNode || 'auto',
              source: 'ssh_proxy',
              wait: true,
              onStdout: (out) => stream.write(out.replace(/\r?\n/g, '\r\n')),
              onStderr: (err) => stream.stderr.write(err.replace(/\r?\n/g, '\r\n'))
            })
            .then((job) => {
              if (job.status === 'terminated_gpu_mismatch') {
                stream.stderr.write(`${job.stderr.replace(/\r?\n/g, '\r\n')}\r\n`);
              }
              prompt();
            });
        } else if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
            stream.write('\b \b');
          }
        } else {
          buffer += ch;
          stream.write(ch);
        }
      }
    });
  }
}
