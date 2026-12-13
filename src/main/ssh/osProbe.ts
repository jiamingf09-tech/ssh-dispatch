import { Client, type ConnectConfig } from 'ssh2';
import { formatNonLinuxWarning } from '../../shared/i18n';
import type { OsProbeResult, SshAuthMethod } from '../../shared/types';

export interface SshTargetConnectionInput {
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  readyTimeoutMs?: number;
}

export function buildSshConnectConfig(input: SshTargetConnectionInput): ConnectConfig {
  const cfg: ConnectConfig = {
    host: input.host,
    port: input.port,
    username: input.username,
    readyTimeout: input.readyTimeoutMs ?? 15_000,
    keepaliveInterval: 10_000,
    keepaliveCountMax: 3
  };
  if (input.authMethod === 'password') {
    cfg.password = input.password ?? '';
  } else {
    cfg.privateKey = input.privateKey ?? '';
    if (input.passphrase) cfg.passphrase = input.passphrase;
  }
  return cfg;
}

export function execOnClient(
  client: Client,
  command: string,
  options?: { stdin?: string; timeoutMs?: number }
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    if (options?.timeoutMs) {
      timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`SSH exec timed out after ${options.timeoutMs}ms`));
        }
      }, options.timeoutMs);
    }

    client.exec(command, (err, stream) => {
      if (err) {
        if (timer) clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
        return;
      }

      let stdout = '';
      let stderr = '';
      stream.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      stream.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      stream.on('close', (code: number | null) => {
        if (timer) clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ stdout, stderr, exitCode: code ?? 0 });
        }
      });

      if (options?.stdin !== undefined) {
        stream.stdin.write(options.stdin);
        stream.stdin.end();
      }
    });
  });
}

export function connectSshClient(input: SshTargetConnectionInput): Promise<Client> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    client.once('ready', () => {
      settled = true;
      resolve(client);
    });
    client.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    client.connect(buildSshConnectConfig(input));
  });
}

export function normalizeLinuxArch(rawArch: string): 'x86_64' | 'aarch64' | 'unknown' {
  const clean = rawArch.trim().toLowerCase();
  if (clean === 'x86_64' || clean === 'amd64') return 'x86_64';
  if (clean === 'aarch64' || clean === 'arm64') return 'aarch64';
  return 'unknown';
}

export async function probeTargetOs(input: SshTargetConnectionInput): Promise<OsProbeResult> {
  const client = await connectSshClient(input);
  try {
    const probeScript = [
      'uname -s',
      'uname -m',
      '(nproc 2>/dev/null || echo 1)',
      "(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)",
      `(grep -E '^PRETTY_NAME=' /etc/os-release 2>/dev/null | head -n 1 | cut -d= -f2- | tr -d '"' || echo '')`,
      `(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null || true)`
    ].join(' && ');

    const { stdout } = await execOnClient(client, probeScript, { timeoutMs: 10_000 });
    const lines = stdout.split(/\r?\n/);
    const kernelName = (lines[0] ?? '').trim();

    if (kernelName !== 'Linux') {
      const { warningZh, warningEn } = formatNonLinuxWarning(kernelName || 'Unknown');
      return {
        allowed: false,
        detectedOs: kernelName || 'Unknown',
        detectedArch: 'unknown',
        warningZh,
        warningEn
      };
    }

    const rawArch = (lines[1] ?? '').trim();
    const detectedArch = normalizeLinuxArch(rawArch);
    const cpuCores = Math.max(1, parseInt((lines[2] ?? '1').trim(), 10) || 1);
    const totalRamMB = Math.max(0, parseInt((lines[3] ?? '0').trim(), 10) || 0);
    const osPrettyName = (lines[4] ?? '').trim() || 'Linux';
    const gpuNames = lines
      .slice(5)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.toLowerCase().includes('not found'));

    return {
      allowed: true,
      detectedOs: 'Linux',
      detectedArch,
      osPrettyName,
      cpuCores,
      totalRamMB,
      gpuNames
    };
  } finally {
    client.end();
  }
}
