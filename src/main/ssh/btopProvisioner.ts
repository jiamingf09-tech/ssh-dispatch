import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Client, ClientChannel } from 'ssh2';
import { execOnClient } from './osProbe';
import { execWithSudo } from './sudoVerifier';

interface BtopArchiveEntry {
  filename: string;
  tarExtractFlag: string;
  size: number;
  sha256: string;
}

interface BtopManifest {
  version: string;
  archives: Record<string, BtopArchiveEntry>;
}

export function resolveBtopResourcesDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'resources/btop'),
    path.resolve(__dirname, '../../../resources/btop'),
    path.resolve(__dirname, '../../resources/btop'),
    ...(typeof process.resourcesPath === 'string'
      ? [path.join(process.resourcesPath, 'btop'), path.join(process.resourcesPath, 'resources/btop')]
      : [])
  ];

  // Return first candidate synchronously; actual file existence is checked asynchronously
  return candidates[0];
}

export async function findExistingBtopDir(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd(), 'resources/btop'),
    path.resolve(__dirname, '../../../resources/btop'),
    path.resolve(__dirname, '../../resources/btop'),
    ...(typeof process.resourcesPath === 'string'
      ? [path.join(process.resourcesPath, 'btop'), path.join(process.resourcesPath, 'resources/btop')]
      : [])
  ];
  for (const dir of candidates) {
    try {
      await fs.access(path.join(dir, 'manifest.json'));
      return dir;
    } catch {
      // try next
    }
  }
  throw new Error(`Embedded btop resources directory not found. Checked: ${candidates.join(', ')}`);
}

function sftpUploadFile(client: Client, localPath: string, remotePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) {
        reject(err);
        return;
      }
      sftp.fastPut(localPath, remotePath, (putErr) => {
        sftp.end();
        if (putErr) reject(putErr);
        else resolve();
      });
    });
  });
}

export async function ensureRemoteBtopInstalled(params: {
  client: Client;
  arch: 'x86_64' | 'aarch64';
  sudoPassword: string;
  onStatus?: (message: string) => void;
}): Promise<{ installed: boolean; binaryPath: string; provisionedOffline: boolean }> {
  const { client, arch, sudoPassword, onStatus } = params;

  // 1. Check if btop is already installed
  const check = await execOnClient(
    client,
    'export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"; command -v btop 2>/dev/null || true',
    { timeoutMs: 8000 }
  );
  const existingPath = check.stdout.trim().split(/\r?\n/)[0]?.trim();
  if (existingPath) {
    onStatus?.(`btop already available at ${existingPath}`);
    return { installed: true, binaryPath: existingPath, provisionedOffline: false };
  }

  // 2. Locate local embedded static btop archive
  const btopDir = await findExistingBtopDir();
  const manifestRaw = await fs.readFile(path.join(btopDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw) as BtopManifest;
  const archiveInfo = manifest.archives[arch] ?? manifest.archives.x86_64;
  if (!archiveInfo) {
    throw new Error(`No embedded static btop archive found for architecture ${arch}`);
  }

  const localArchivePath = path.join(btopDir, archiveInfo.filename);
  const fileBuf = await fs.readFile(localArchivePath);
  const digest = crypto.createHash('sha256').update(fileBuf).digest('hex');
  if (archiveInfo.sha256 && digest !== archiveInfo.sha256) {
    throw new Error(`Embedded btop archive checksum mismatch for ${archiveInfo.filename}`);
  }

  const nonce = crypto.randomBytes(6).toString('hex');
  const remoteArchive = `/tmp/.sshd_btop_${nonce}${archiveInfo.filename.endsWith('.tbz') ? '.tbz' : '.tar.gz'}`;
  const remoteExtractDir = `/tmp/.sshd_btop_extract_${nonce}`;

  onStatus?.(`Uploading embedded offline btop (${arch}) via SFTP...`);
  await sftpUploadFile(client, localArchivePath, remoteArchive);

  try {
    onStatus?.('Extracting and installing offline btop with sudo...');
    await execOnClient(
      client,
      `mkdir -p "${remoteExtractDir}" && tar ${archiveInfo.tarExtractFlag} "${remoteArchive}" -C "${remoteExtractDir}"`,
      { timeoutMs: 25_000 }
    );

    // Find extracted btop binary (usually ./btop/bin/btop)
    const findBin = await execOnClient(
      client,
      `find "${remoteExtractDir}" -type f -name btop | head -n 1`,
      { timeoutMs: 5000 }
    );
    const extractedBin = findBin.stdout.trim();
    if (!extractedBin) {
      throw new Error('Extracted btop archive did not contain btop binary');
    }

    const sudoInstall = await execWithSudo(
      client,
      sudoPassword,
      `sh -c 'mkdir -p /usr/local/bin && install -m 0755 "${extractedBin}" /usr/local/bin/btop'`,
      15_000
    );

    if (sudoInstall.exitCode === 0) {
      return { installed: true, binaryPath: '/usr/local/bin/btop', provisionedOffline: true };
    }

    // Fallback to user-local bin if /usr/local is read-only
    const userInstall = await execOnClient(
      client,
      `mkdir -p "$HOME/.local/bin" && install -m 0755 "${extractedBin}" "$HOME/.local/bin/btop" && echo "$HOME/.local/bin/btop"`,
      { timeoutMs: 10_000 }
    );
    if (userInstall.exitCode === 0) {
      return {
        installed: true,
        binaryPath: userInstall.stdout.trim() || '$HOME/.local/bin/btop',
        provisionedOffline: true
      };
    }

    throw new Error(
      `Failed to install btop: ${sudoInstall.stderr.trim() || userInstall.stderr.trim()}`
    );
  } finally {
    await execOnClient(client, `rm -rf "${remoteArchive}" "${remoteExtractDir}"`, {
      timeoutMs: 5000
    }).catch(() => undefined);
  }
}

export function startRemoteBtopPty(params: {
  client: Client;
  binaryPath: string;
  cols: number;
  rows: number;
  onData: (chunk: string) => void;
  onClose: () => void;
}): Promise<ClientChannel> {
  const { client, binaryPath, cols, rows, onData, onClose } = params;
  return new Promise((resolve, reject) => {
    // Launch btop via exec with an allocated PTY instead of an interactive shell
    // so startup commands never pollute ~/.bash_history or echo into the pane.
    const launchCmd = [
      'export TERM=xterm-256color',
      'export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"',
      'mkdir -p "$HOME/.config/btop"',
      'if [ ! -f "$HOME/.config/btop/btop.conf" ]; then printf "update_ms = 1500\\nrounded_corners = True\\n" > "$HOME/.config/btop/btop.conf"; fi',
      `exec "${binaryPath}" --utf-force`
    ].join('; ');

    client.exec(
      launchCmd,
      {
        pty: {
          term: 'xterm-256color',
          cols: Math.max(40, cols),
          rows: Math.max(12, rows)
        }
      },
      (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        stream.on('data', (d: Buffer) => onData(d.toString('utf8')));
        stream.stderr.on('data', (d: Buffer) => onData(d.toString('utf8')));
        stream.on('close', onClose);
        resolve(stream);
      }
    );
  });
}
