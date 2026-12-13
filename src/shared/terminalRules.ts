const ANSI_ESCAPE_RE = /(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|(?:\x1b\[[0-9;?]*[ -/]*[@-~])/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Extract the command typed at a genuine shell prompt (`$ `, `# `, `% `).
 * Intentionally ignores continuation prompts (`> `) and interactive password/confirmation
 * prompts (`[sudo] password for user:`, `Password:`, `[Y/n]`) so Enter passes directly to PTY.
 */
export function extractShellPromptCommand(rawLine: string): string {
  const cleaned = stripAnsi(rawLine).trim();
  if (!cleaned) return '';

  // Explicitly skip known interactive prompts even if they happen to contain punctuation
  if (
    /^(?:\[sudo\]\s*password|password\s*:|enter passphrase|are you sure|continue\b)/i.test(cleaned)
  ) {
    return '';
  }

  const m = cleaned.match(/^(?:.*?)[\$#%]\s+(.+)$/);
  if (m && m[1] !== undefined) {
    return m[1].trim();
  }
  return '';
}

const LIGHTWEIGHT_QUERY_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'dir',
  'pwd',
  'cd',
  'pushd',
  'popd',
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
  'reset',
  'history',
  'mkdir',
  'touch',
  'cp',
  'mv',
  'rm',
  'rmdir',
  'ln',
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
  'nvtop',
  'glances',
  'iotop',
  'journalctl',
  'dmesg',
  'man',
  'watch',
  'find',
  'grep',
  'rg',
  'awk',
  'sed',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'jq',
  'ping',
  'curl',
  'wget',
  'dig',
  'nslookup',
  'host',
  'lsmod',
  'mount',
  'umount'
]);

const POWER_LIFECYCLE_COMMANDS = new Set([
  'poweroff',
  'reboot',
  'shutdown',
  'halt',
  'init',
  'telinit',
  'systemctl',
  'service'
]);

const INTERACTIVE_OR_ADMIN_COMMANDS = new Set([
  'vim',
  'vi',
  'nvim',
  'nano',
  'emacs',
  'tmux',
  'screen',
  'ssh',
  'sftp',
  'su',
  'passwd',
  'exit',
  'logout',
  'kill',
  'pkill',
  'killall',
  'bg',
  'fg',
  'jobs',
  'source',
  '.',
  'visudo',
  'crontab',
  'stty',
  'chsh',
  'usermod'
]);

const SUDO_TWO_TOKEN_FLAGS = new Set(['-u', '-g', '-h', '-p', '-r', '-t', '-C', '-T', '-U']);

function unwrapLeadingCommand(part: string): { base: string; rest: string[] } {
  const tokens = part.trim().split(/\s+/).filter(Boolean);
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx++;
  }
  if (tokens[idx] === 'sudo') {
    idx++;
    while (idx < tokens.length && tokens[idx].startsWith('-')) {
      const flag = tokens[idx];
      idx++;
      if (SUDO_TWO_TOKEN_FLAGS.has(flag) && idx < tokens.length) {
        idx++;
      }
    }
  }
  const cmd = tokens[idx] || '';
  const base = cmd.split('/').pop() || '';
  return { base, rest: tokens.slice(idx + 1) };
}

function splitCommandParts(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Determine whether an interactively entered terminal command should bypass Pi Slurm
 * interception and go directly to the remote PTY.
 */
export function shouldFastPassTerminalCommand(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (!trimmed) return true;

  const parts = splitCommandParts(trimmed);
  if (parts.length === 0) return true;

  // Allow leading power/lifecycle commands even if chained with `&`
  const firstHead = unwrapLeadingCommand(parts[0]).base;
  if (/(?:^|\s)&\s*$/.test(trimmed) || trimmed.includes('$(') || trimmed.includes('`')) {
    if (!POWER_LIFECYCLE_COMMANDS.has(firstHead)) {
      return false;
    }
  }

  for (const part of parts) {
    const { base, rest } = unwrapLeadingCommand(part);
    if (!base) continue;

    if (
      LIGHTWEIGHT_QUERY_COMMANDS.has(base) ||
      POWER_LIFECYCLE_COMMANDS.has(base) ||
      INTERACTIVE_OR_ADMIN_COMMANDS.has(base)
    ) {
      continue;
    }

    if (base === 'git') {
      const sub = rest[0] || '';
      if (!['status', 'branch', 'log', 'diff', 'show', 'remote', 'tag', 'rev-parse'].includes(sub)) {
        return false;
      }
      continue;
    }

    if (base === 'conda' || base === 'mamba') {
      const sub = rest[0] || '';
      if (!['activate', 'deactivate', 'info', 'env'].includes(sub)) {
        return false;
      }
      continue;
    }

    return false;
  }

  return true;
}

export type PowerCommandKind = 'poweroff' | 'reboot' | 'cancel_shutdown';

export function detectPowerCommand(rawCmd: string): PowerCommandKind | null {
  const trimmed = rawCmd.trim();
  if (!trimmed) return null;

  const parts = splitCommandParts(trimmed);
  let detected: PowerCommandKind | null = null;

  for (const part of parts) {
    const { base, rest } = unwrapLeadingCommand(part);
    if (!base) continue;

    if (base === 'shutdown') {
      if (rest.includes('-c') || rest.includes('--cancel')) {
        return 'cancel_shutdown';
      }
      if (rest.includes('-r') || rest.includes('--reboot')) {
        detected = 'reboot';
      } else {
        detected = 'poweroff';
      }
      continue;
    }

    if (base === 'poweroff' || base === 'halt') {
      detected = 'poweroff';
      continue;
    }

    if (base === 'reboot') {
      detected = 'reboot';
      continue;
    }

    if (base === 'init' || base === 'telinit') {
      if (rest[0] === '0') detected = 'poweroff';
      else if (rest[0] === '6') detected = 'reboot';
      continue;
    }

    if (base === 'systemctl') {
      const sub = rest.find((t) => !t.startsWith('-')) || '';
      if (sub === 'poweroff' || sub === 'halt') {
        detected = 'poweroff';
      } else if (sub === 'reboot' || sub === 'kexec') {
        detected = 'reboot';
      }
    }
  }

  return detected;
}

export function detectPowerBroadcast(rawOutput: string): 'poweroff' | 'reboot' | null {
  const cleaned = stripAnsi(rawOutput);
  if (
    /the system will power off now/i.test(cleaned) ||
    /the system is going down for (?:system )?(?:power\s*off|power-off|halt)/i.test(cleaned) ||
    /going down for (?:system )?(?:power\s*off|power-off|halt)/i.test(cleaned) ||
    /system halted/i.test(cleaned) ||
    /reached target (?:power-off|shutdown)/i.test(cleaned) ||
    /powering off\b/i.test(cleaned)
  ) {
    return 'poweroff';
  }

  if (
    /the system will reboot now/i.test(cleaned) ||
    /the system is going down for reboot/i.test(cleaned) ||
    /going down for reboot/i.test(cleaned) ||
    /reached target reboot/i.test(cleaned)
  ) {
    return 'reboot';
  }

  return null;
}
