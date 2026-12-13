import { formatGpuMismatchReport } from '../../shared/i18n';

export interface GpuProbeResult {
  errored: boolean;
  terminated: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  reportZh: string;
  reportEn: string;
  combinedReport: string;
}

const GPU_ERROR_SIGNATURES = [
  /no nvidia driver/i,
  /nvidia driver on your system/i,
  /cuda error/i,
  /cuda.*unavailable/i,
  /no cuda[- ]?capable/i,
  /torch\.cuda\.is_available\(\)\s*(?:is|==)\s*false/i,
  /found no nvidia/i,
  /nvidia-smi.*(?:not found|failed|could not communicate)/i,
  /no gpu(?:s)? (?:found|available|detected)/i,
  /hip(?:error| runtime)/i,
  /rocm.*not found/i
];

export function hasExplicitGpuError(output: string): boolean {
  return GPU_ERROR_SIGNATURES.some((re) => re.test(output));
}

export interface GpuProbeRunner {
  execCommand: (
    hostId: string,
    command: string,
    options?: {
      cwd?: string;
      timeoutMs?: number;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
      signal?: AbortSignal;
    }
  ) => Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
}

export async function probeCommandOnGpulessServer(params: {
  runner: GpuProbeRunner;
  hostId: string;
  hostName: string;
  command: string;
  cwd?: string;
  probeTimeoutMs?: number;
  signal?: AbortSignal;
}): Promise<GpuProbeResult> {
  const timeoutMs = params.probeTimeoutMs ?? 4500;
  const controller = new AbortController();
  let capturedStdout = '';
  let capturedStderr = '';
  let pgid: string | null = null;
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (params.signal?.aborted) {
    controller.abort();
  } else {
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
  }

  const escapedCmd = params.command.replace(/'/g, `'\\''`);
  const wrappedProbeCmd = `sh -c 'echo "__SSHD_PGID__:$$"; ${escapedCmd}'`;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let exitCode: number | null = null;
  try {
    const res = await params.runner.execCommand(params.hostId, wrappedProbeCmd, {
      cwd: params.cwd,
      signal: controller.signal,
      onStdout: (chunk) => {
        capturedStdout += chunk;
        const match = capturedStdout.match(/__SSHD_PGID__:(\d+)/);
        if (match) pgid = match[1];
        // Early stop if explicit GPU error printed while still running
        if (hasExplicitGpuError(capturedStdout + '\n' + capturedStderr)) {
          clearTimeout(timer);
          controller.abort();
        }
      },
      onStderr: (chunk) => {
        capturedStderr += chunk;
        if (hasExplicitGpuError(capturedStdout + '\n' + capturedStderr)) {
          clearTimeout(timer);
          controller.abort();
        }
      }
    });
    exitCode = res.exitCode;
    if (!capturedStdout && res.stdout) capturedStdout = res.stdout;
    if (!capturedStderr && res.stderr) capturedStderr = res.stderr;
  } catch (err) {
    capturedStderr += `\n${err instanceof Error ? err.message : String(err)}`;
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onExternalAbort);
  }

  // Strip internal PGID marker from visible output
  const cleanStdout = capturedStdout.replace(/__SSHD_PGID__:\d+\r?\n?/g, '').trim();
  const cleanStderr = capturedStderr.trim();
  const combinedOut = `${cleanStderr}\n${cleanStdout}`.trim();

  // Ensure any lingering remote process group is terminated cleanly
  if (pgid) {
    await params.runner
      .execCommand(
        params.hostId,
        `kill -TERM -${pgid} 2>/dev/null || kill -TERM ${pgid} 2>/dev/null; sleep 0.2; kill -KILL -${pgid} 2>/dev/null || kill -KILL ${pgid} 2>/dev/null || true`,
        { timeoutMs: 3000 }
      )
      .catch(() => undefined);
  }

  // Branch A: Server or command explicitly errored out due to missing GPU or non-zero failure
  const explicitGpuErr = hasExplicitGpuError(combinedOut);
  const failedQuickly = !timedOut && exitCode !== null && exitCode !== 0;

  if (explicitGpuErr || failedQuickly) {
    const report = formatGpuMismatchReport({
      errored: true,
      hostName: params.hostName,
      command: params.command,
      exitCode: exitCode ?? 1,
      stdout: cleanStdout,
      stderr: cleanStderr
    });
    return {
      errored: true,
      terminated: true,
      exitCode: exitCode ?? 1,
      stdout: cleanStdout,
      stderr: cleanStderr,
      reportZh: report.reportZh,
      reportEn: report.reportEn,
      combinedReport: report.combined
    };
  }

  // Branch B: Server did NOT error out (silently swallowed missing GPU or fell back to CPU)
  const runtimeStatusZh = timedOut
    ? `进程在 ${timeoutMs}ms 探测窗口内持续运行且未抛出错误（疑似静默回退至 CPU 或忽略 GPU 缺失），已被强制终止`
    : `进程以退出码 ${exitCode ?? 0} 静默结束但未抛出 GPU 缺失错误，已被拦截标记为异常`;
  const runtimeStatusEn = timedOut
    ? `Process remained running for ${timeoutMs}ms without raising an error (likely silent CPU fallback or swallowed GPU failure) and was forcibly terminated`
    : `Process exited with code ${exitCode ?? 0} silently without raising a missing-GPU error and was flagged`;

  const report = formatGpuMismatchReport({
    errored: false,
    hostName: params.hostName,
    command: params.command,
    exitCode,
    stdout: cleanStdout,
    stderr: cleanStderr,
    runtimeStatusZh,
    runtimeStatusEn
  });

  return {
    errored: false,
    terminated: true,
    exitCode: 143,
    stdout: cleanStdout,
    stderr: cleanStderr,
    reportZh: report.reportZh,
    reportEn: report.reportEn,
    combinedReport: report.combined
  };
}
