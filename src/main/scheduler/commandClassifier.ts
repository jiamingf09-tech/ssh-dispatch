export interface CommandClassification {
  tier: 'query' | 'compute';
  fastPass: boolean;
  reason: string;
}

const QUERY_BASE_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'dir',
  'pwd',
  'cd',
  'echo',
  'printf',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'stat',
  'file',
  'wc',
  'whoami',
  'id',
  'groups',
  'uname',
  'hostname',
  'date',
  'uptime',
  'free',
  'df',
  'du',
  'ps',
  'pgrep',
  'pstree',
  'nvidia-smi',
  'rocm-smi',
  'lspci',
  'lsusb',
  'lsblk',
  'lscpu',
  'ip',
  'ifconfig',
  'ss',
  'netstat',
  'which',
  'whereis',
  'type',
  'alias',
  'export',
  'unset',
  'env',
  'printenv',
  'clear',
  'history',
  'mkdir',
  'touch',
  'cp',
  'mv',
  'chmod',
  'chown',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'true',
  'false',
  'test',
  '[',
  'top',
  'htop',
  'btop',
  'poweroff',
  'halt',
  'shutdown',
  'reboot',
  'init',
  'telinit',
  'exit',
  'logout',
  'kill',
  'pkill',
  'killall',
  'dmesg',
  'reset',
  'source',
  '.'
]);

const HEAVY_COMPUTE_COMMANDS = new Set([
  'python',
  'python3',
  'pytest',
  'torchrun',
  'accelerate',
  'deepspeed',
  'vllm',
  'ollama',
  'llama-cli',
  'llama-server',
  'cargo',
  'rustc',
  'gcc',
  'g++',
  'clang',
  'clang++',
  'cmake',
  'make',
  'ninja',
  'go',
  'mvn',
  'gradle',
  'docker',
  'podman',
  'apptainer',
  'singularity',
  'ffmpeg',
  'tar',
  'gzip',
  'bzip2',
  'xz',
  '7z',
  'zip',
  'unzip',
  'rsync',
  'stress',
  'stress-ng',
  'fio',
  'mpirun',
  'mpiexec',
  'srun',
  'nohup',
  'uv',
  'conda',
  'mamba',
  'pip',
  'pip3',
  'npm',
  'pnpm',
  'yarn',
  'node',
  'deno',
  'bun'
]);

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      const two = command.slice(i, i + 2);
      if (two === '&&' || two === '||') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i++;
        continue;
      }
      if (ch === ';' || ch === '|' || ch === '\n') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function tokenizeSegment(seg: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function classifySingleSegment(seg: string): { isQuery: boolean; reason: string } {
  const tokens = tokenizeSegment(seg);
  if (tokens.length === 0) return { isQuery: true, reason: 'Empty segment' };

  // Strip leading env assignments (e.g. FOO=bar cmd) and sudo
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx++;
  }
  if (idx >= tokens.length) {
    return { isQuery: true, reason: 'Environment assignment' };
  }
  if (tokens[idx] === 'sudo') {
    idx++;
    while (idx < tokens.length && tokens[idx].startsWith('-')) {
      idx++;
    }
  }
  if (idx >= tokens.length) return { isQuery: true, reason: 'Sudo prefix' };

  const cmd = tokens[idx];
  const baseName = cmd.includes('/') ? cmd.split('/').pop() || cmd : cmd;
  const rest = tokens.slice(idx + 1);

  if (cmd.startsWith('./') || cmd.startsWith('/')) {
    if (!QUERY_BASE_COMMANDS.has(baseName)) {
      return { isQuery: false, reason: `Executable script/binary: ${cmd}` };
    }
  }

  if (baseName === 'bash' || baseName === 'sh' || baseName === 'zsh') {
    return { isQuery: false, reason: `Shell script invocation: ${baseName}` };
  }

  if (HEAVY_COMPUTE_COMMANDS.has(baseName)) {
    return { isQuery: false, reason: `Compute/build runtime: ${baseName}` };
  }

  if (baseName === 'git') {
    const sub = rest[0] || '';
    if (['status', 'branch', 'log', 'diff', 'show', 'remote', 'tag', 'rev-parse'].includes(sub)) {
      return { isQuery: true, reason: `Read-only git ${sub}` };
    }
    return { isQuery: false, reason: `Mutating or network git subcommand: ${sub}` };
  }

  if (baseName === 'systemctl') {
    const sub = rest[0] || '';
    if (
      ['status', 'is-active', 'list-units', 'poweroff', 'halt', 'reboot', 'suspend', 'hibernate', 'kexec'].includes(
        sub
      )
    ) {
      return { isQuery: true, reason: `Systemctl ${sub}` };
    }
    return { isQuery: false, reason: `Systemctl control: ${sub}` };
  }

  if (baseName === 'journalctl') {
    return { isQuery: true, reason: 'Log inspection' };
  }

  if (QUERY_BASE_COMMANDS.has(baseName)) {
    return { isQuery: true, reason: `Standard query command: ${baseName}` };
  }

  return { isQuery: false, reason: `Unclassified/custom command: ${baseName}` };
}

export function classifyCommand(rawCommand: string): CommandClassification {
  const command = rawCommand.trim();
  if (!command) {
    return { tier: 'query', fastPass: true, reason: 'Empty command' };
  }

  // Background or subshell execution always requires scheduler scrutiny
  if (/(?:^|\s)&\s*$/.test(command) || command.includes('$(') || command.includes('`')) {
    return {
      tier: 'compute',
      fastPass: false,
      reason: 'Background job or subshell expansion detected'
    };
  }

  const segments = splitShellSegments(command);
  for (const seg of segments) {
    const check = classifySingleSegment(seg);
    if (!check.isQuery) {
      return {
        tier: 'compute',
        fastPass: false,
        reason: check.reason
      };
    }
  }

  return {
    tier: 'query',
    fastPass: true,
    reason: 'All command segments are lightweight queries'
  };
}
