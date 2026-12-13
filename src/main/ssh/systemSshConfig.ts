import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { PublicHostInfo, SystemSshCheckResult, SystemSshHostCandidate } from '../../shared/types';

export type RawSystemSshHost = Omit<SystemSshHostCandidate, 'alreadyMounted' | 'isNew'>;

const GIT_ONLY_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'bitbucket.org',
  'gitee.com',
  'ssh.dev.azure.com'
]);

const DEFAULT_KEY_FILES = ['id_ed25519', 'id_rsa', 'id_ecdsa'];

function expandTilde(rawPath: string, homeDir: string): string {
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (cleaned === '~') return homeDir;
  if (cleaned.startsWith('~/')) return path.join(homeDir, cleaned.slice(2));
  return cleaned;
}

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function parseDirective(line: string): { key: string; value: string } | null {
  const trimmed = stripComment(line).trim();
  if (!trimmed) return null;

  // Support both "Key Value" and "Key=Value"
  const eqMatch = trimmed.match(/^([A-Za-z][A-Za-z0-9]*)\s*=\s*(.+)$/);
  if (eqMatch) {
    return { key: eqMatch[1].toLowerCase(), value: eqMatch[2].trim() };
  }
  const spaceMatch = trimmed.match(/^([A-Za-z][A-Za-z0-9]*)\s+(.+)$/);
  if (spaceMatch) {
    return { key: spaceMatch[1].toLowerCase(), value: spaceMatch[2].trim() };
  }
  return null;
}

async function resolveIncludeFiles(
  pattern: string,
  sshDir: string,
  homeDir: string
): Promise<string[]> {
  const expanded = expandTilde(pattern, homeDir);
  const absPattern = path.isAbsolute(expanded) ? expanded : path.join(sshDir, expanded);

  if (!absPattern.includes('*')) {
    try {
      const stat = await fs.stat(absPattern);
      return stat.isFile() ? [absPattern] : [];
    } catch {
      return [];
    }
  }

  const dir = path.dirname(absPattern);
  const basePattern = path.basename(absPattern);
  const regexStr =
    '^' +
    basePattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.') +
    '$';
  const re = new RegExp(regexStr);

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && re.test(e.name))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

async function resolveReadableKey(
  explicitPaths: string[],
  sshDir: string,
  homeDir: string
): Promise<string | undefined> {
  for (const raw of explicitPaths) {
    const abs = path.isAbsolute(expandTilde(raw, homeDir))
      ? expandTilde(raw, homeDir)
      : path.join(sshDir, expandTilde(raw, homeDir));
    try {
      await fs.access(abs, fs.constants.R_OK);
      return abs;
    } catch {
      // try next
    }
  }

  for (const name of DEFAULT_KEY_FILES) {
    const abs = path.join(sshDir, name);
    try {
      await fs.access(abs, fs.constants.R_OK);
      return abs;
    } catch {
      // try next
    }
  }

  return undefined;
}

interface ParsedHostBlock {
  patterns: string[];
  hostName?: string;
  user?: string;
  port?: number;
  identityFiles: string[];
  proxyJump?: string;
  sourceFile: string;
}

async function parseConfigFileRecursive(
  filePath: string,
  sshDir: string,
  homeDir: string,
  depth: number,
  visited: Set<string>,
  blocks: ParsedHostBlock[]
): Promise<void> {
  if (depth > 3 || visited.has(filePath)) return;
  visited.add(filePath);

  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf8');
  } catch {
    return;
  }

  let currentBlock: ParsedHostBlock | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const parsed = parseDirective(rawLine);
    if (!parsed) continue;

    if (parsed.key === 'include') {
      const patterns = parsed.value.split(/\s+/).filter(Boolean);
      for (const pat of patterns) {
        const files = await resolveIncludeFiles(pat, sshDir, homeDir);
        for (const incFile of files) {
          await parseConfigFileRecursive(incFile, sshDir, homeDir, depth + 1, visited, blocks);
        }
      }
      continue;
    }

    if (parsed.key === 'host') {
      const patterns = parsed.value.split(/\s+/).filter(Boolean);
      currentBlock = {
        patterns,
        identityFiles: [],
        sourceFile: filePath
      };
      blocks.push(currentBlock);
      continue;
    }

    if (parsed.key === 'match') {
      currentBlock = null;
      continue;
    }

    if (!currentBlock) {
      currentBlock = {
        patterns: ['*'],
        identityFiles: [],
        sourceFile: filePath
      };
      blocks.push(currentBlock);
    }

    if (parsed.key === 'hostname') {
      currentBlock.hostName = parsed.value.replace(/^["']|["']$/g, '');
    } else if (parsed.key === 'user') {
      currentBlock.user = parsed.value.replace(/^["']|["']$/g, '');
    } else if (parsed.key === 'port') {
      const p = parseInt(parsed.value, 10);
      if (p > 0 && p <= 65535) currentBlock.port = p;
    } else if (parsed.key === 'identityfile') {
      currentBlock.identityFiles.push(parsed.value);
    } else if (parsed.key === 'proxyjump') {
      currentBlock.proxyJump = parsed.value;
    }
  }
}

export async function discoverSystemSshHosts(options?: {
  sshDir?: string;
  defaultUser?: string;
  homeDir?: string;
}): Promise<RawSystemSshHost[]> {
  const homeDir = options?.homeDir ?? os.homedir();
  const sshDir = options?.sshDir ?? path.join(homeDir, '.ssh');
  const defaultUser = options?.defaultUser ?? os.userInfo().username;
  const mainConfig = path.join(sshDir, 'config');

  const blocks: ParsedHostBlock[] = [];
  await parseConfigFileRecursive(mainConfig, sshDir, homeDir, 0, new Set(), blocks);

  // Gather Host * defaults
  let globalUser: string | undefined;
  let globalPort: number | undefined;
  const globalIdentityFiles: string[] = [];

  for (const b of blocks) {
    if (b.patterns.includes('*')) {
      if (b.user && !globalUser) globalUser = b.user;
      if (b.port && !globalPort) globalPort = b.port;
      globalIdentityFiles.push(...b.identityFiles);
    }
  }

  const seenConfigKeys = new Set<string>();
  const results: RawSystemSshHost[] = [];

  for (const block of blocks) {
    for (const alias of block.patterns) {
      if (!alias || alias.includes('*') || alias.includes('?') || alias.startsWith('!')) {
        continue;
      }

      const resolvedHost = (block.hostName || alias).trim();
      if (
        GIT_ONLY_HOSTS.has(alias.toLowerCase()) ||
        GIT_ONLY_HOSTS.has(resolvedHost.toLowerCase())
      ) {
        continue;
      }

      const resolvedPort = block.port ?? globalPort ?? 22;
      const resolvedUser = block.user ?? globalUser ?? defaultUser;
      const configKey = `${alias}::${resolvedUser}@${resolvedHost}:${resolvedPort}`;
      if (seenConfigKeys.has(configKey)) continue;
      seenConfigKeys.add(configKey);

      const identityFile = await resolveReadableKey(
        [...block.identityFiles, ...globalIdentityFiles],
        sshDir,
        homeDir
      );

      results.push({
        configKey,
        alias,
        host: resolvedHost,
        port: resolvedPort,
        username: resolvedUser,
        identityFile,
        proxyJump: block.proxyJump,
        sourceFile: block.sourceFile
      });
    }
  }

  return results;
}

export async function checkSystemSshHosts(params: {
  mountedHosts: PublicHostInfo[];
  promptState: { initialized: boolean; seenKeys: Set<string> };
  sshDir?: string;
  defaultUser?: string;
  homeDir?: string;
}): Promise<SystemSshCheckResult> {
  const raw = await discoverSystemSshHosts({
    sshDir: params.sshDir,
    defaultUser: params.defaultUser,
    homeDir: params.homeDir
  });

  const candidates: SystemSshHostCandidate[] = raw.map((item) => {
    const alreadyMounted = params.mountedHosts.some(
      (h) =>
        (h.host === item.host && h.port === item.port && h.username === item.username) ||
        h.name === item.alias
    );
    const isNew = !params.promptState.initialized || !params.promptState.seenKeys.has(item.configKey);
    return {
      ...item,
      alreadyMounted,
      isNew
    };
  });

  const unmounted = candidates.filter((c) => !c.alreadyMounted);

  if (!params.promptState.initialized && unmounted.length > 0) {
    return {
      candidates,
      shouldAutoPrompt: true,
      promptReason: 'first_time'
    };
  }

  if (params.promptState.initialized && unmounted.some((c) => c.isNew)) {
    return {
      candidates,
      shouldAutoPrompt: true,
      promptReason: 'new_added'
    };
  }

  return {
    candidates,
    shouldAutoPrompt: false,
    promptReason: 'none'
  };
}
