import crypto from 'node:crypto';
import type {
  JobSource,
  LlmProviderConfig,
  NodeTelemetry,
  PiSchedulingAnalysis,
  PublicHostInfo,
  ScheduledJob
} from '../../shared/types';
import { PiSchedulerHarness } from '../agent/piHarness';
import { classifyCommand } from './commandClassifier';
import { probeCommandOnGpulessServer } from './gpuProbeGuard';

export interface SchedulerRuntimeAdapter {
  listHosts: () => PublicHostInfo[];
  getConnectedHostIds: () => string[];
  getTelemetry: (hostId: string) => NodeTelemetry | undefined;
  getAllTelemetry: () => NodeTelemetry[];
  getActiveLlmConfig: () => LlmProviderConfig | undefined;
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
  readRemoteFileHead: (hostId: string, filePath: string, maxLines?: number) => Promise<string>;
  writeTerminalNotice?: (hostId: string, text: string) => void;
  onJobUpdate?: (job: ScheduledJob) => void;
  onJobDeleted?: (jobId: string) => void;
}

interface InternalJobEntry {
  job: ScheduledJob;
  abortController: AbortController;
  cancelled: boolean;
  completionResolvers: Array<(job: ScheduledJob) => void>;
}

export class SlurmScheduler {
  private readonly adapter: SchedulerRuntimeAdapter;
  private readonly piHarness: PiSchedulerHarness;
  private readonly jobs = new Map<string, InternalJobEntry>();
  private readonly queueOrder: string[] = [];
  private readonly probeTimeoutMs: number;
  private queuePollTimer: NodeJS.Timeout | null = null;

  constructor(
    adapter: SchedulerRuntimeAdapter,
    options?: { piHarness?: PiSchedulerHarness; probeTimeoutMs?: number }
  ) {
    this.adapter = adapter;
    this.piHarness = options?.piHarness ?? new PiSchedulerHarness();
    this.probeTimeoutMs = options?.probeTimeoutMs ?? 4500;
    this.queuePollTimer = setInterval(() => {
      void this.drainQueue();
    }, 3000);
    this.queuePollTimer.unref?.();
  }

  dispose(): void {
    if (this.queuePollTimer) {
      clearInterval(this.queuePollTimer);
      this.queuePollTimer = null;
    }
    for (const entry of this.jobs.values()) {
      entry.abortController?.abort();
    }
  }

  listJobs(): ScheduledJob[] {
    return Array.from(this.jobs.values())
      .map((e) => ({ ...e.job }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  getJob(jobId: string): ScheduledJob | undefined {
    const entry = this.jobs.get(jobId);
    return entry ? { ...entry.job } : undefined;
  }

  async cancelJob(jobId: string): Promise<ScheduledJob | undefined> {
    const entry = this.jobs.get(jobId);
    if (!entry) return undefined;

    entry.cancelled = true;
    const qIdx = this.queueOrder.indexOf(jobId);
    if (qIdx >= 0) {
      this.queueOrder.splice(qIdx, 1);
      this.refreshQueuePositions();
    }

    entry.abortController.abort();
    entry.job.status = 'cancelled';
    entry.job.queuePosition = undefined;
    entry.job.exitCode = 130;
    entry.job.finishedAt = Date.now();
    entry.job.bilingualReportZh = '任务已被用户或调度器取消。';
    entry.job.bilingualReportEn = 'Job cancelled by user or scheduler.';
    if (!entry.job.stderr.includes('cancelled by user')) {
      entry.job.stderr += `\n[SSH-Dispatch] ${entry.job.bilingualReportZh} / ${entry.job.bilingualReportEn}\n`;
    }
    this.emitJob(entry);
    this.resolveJobWaiters(entry);
    void this.drainQueue();
    return { ...entry.job };
  }

  async deleteJob(jobId: string): Promise<boolean> {
    const entry = this.jobs.get(jobId);
    if (!entry) return false;

    const status = entry.job.status;
    if (
      status === 'running' ||
      status === 'queued' ||
      status === 'analyzing' ||
      status === 'probing_gpu'
    ) {
      await this.cancelJob(jobId);
    }

    this.jobs.delete(jobId);
    this.adapter.onJobDeleted?.(jobId);
    return true;
  }

  async submitCommand(params: {
    command: string;
    requestedNode?: string;
    cwd?: string;
    source: JobSource;
    wait?: boolean;
    onStdout?: (chunk: string) => void;
    onStderr?: (chunk: string) => void;
  }): Promise<ScheduledJob> {
    const requestedNode = (params.requestedNode || 'auto').trim() || 'auto';
    const classification = classifyCommand(params.command);
    const id = `job-${crypto.randomBytes(4).toString('hex')}`;

    const job: ScheduledJob = {
      id,
      command: params.command,
      cwd: params.cwd,
      requestedNode,
      source: params.source,
      status: 'analyzing',
      tier: classification.tier,
      stdout: '',
      stderr: '',
      createdAt: Date.now()
    };

    const entry: InternalJobEntry = {
      job,
      abortController: new AbortController(),
      cancelled: false,
      completionResolvers: []
    };
    this.jobs.set(id, entry);
    this.emitJob(entry);

    const processPromise = this.processSubmittedJob(entry, classification.fastPass, {
      onStdout: params.onStdout,
      onStderr: params.onStderr
    });

    if (params.wait === false) {
      void processPromise;
      return { ...entry.job };
    }

    await processPromise;
    return { ...entry.job };
  }

  private resolveTargetHost(requestedNode: string, preferredNodeId?: string): PublicHostInfo | undefined {
    const hosts = this.adapter.listHosts();
    const connectedIds = new Set(this.adapter.getConnectedHostIds());
    const availableHosts = hosts.filter((h) => connectedIds.has(h.id));
    const pool = availableHosts.length > 0 ? availableHosts : hosts;

    if (requestedNode !== 'auto') {
      return pool.find((h) => h.id === requestedNode || h.name === requestedNode);
    }
    if (preferredNodeId) {
      const preferred = pool.find((h) => h.id === preferredNodeId || h.name === preferredNodeId);
      if (preferred) return preferred;
    }
    return pool[0];
  }

  private hasCapacityForJob(nodeId: string, analysis: PiSchedulingAnalysis): boolean {
    const host = this.adapter.listHosts().find((h) => h.id === nodeId);
    const tel = this.adapter.getTelemetry(nodeId);
    const runningOnNode = Array.from(this.jobs.values())
      .map((e) => e.job)
      .filter((j) => j.resolvedNodeId === nodeId && j.status === 'running');

    const reservedCpu = runningOnNode.reduce(
      (sum, j) => sum + (j.analysis?.resourceEstimate.cpuPercent ?? 20),
      0
    );
    const reservedRam = runningOnNode.reduce(
      (sum, j) => sum + (j.analysis?.resourceEstimate.ramMB ?? 512),
      0
    );
    const reservedVram = runningOnNode.reduce(
      (sum, j) => sum + (j.analysis?.resourceEstimate.vramMB ?? 0),
      0
    );

    const liveCpu = tel?.cpuPercent ?? 0;
    const totalRam =
      (tel && tel.ramTotalMB >= 256 ? tel.ramTotalMB : host?.totalRamMB) || 16384;
    const liveRam = tel?.ramUsedMB ?? 0;

    const totalVram =
      tel && tel.gpus.length > 0
        ? tel.gpus.reduce((sum, g) => sum + g.memoryTotalMB, 0)
        : 0;
    const liveVram =
      tel && tel.gpus.length > 0
        ? tel.gpus.reduce((sum, g) => sum + g.memoryUsedMB, 0)
        : 0;

    // If no managed job is currently running on this node, allow even full-node jobs (e.g. 94% CPU)
    // unless the server already has heavy unmanaged live load.
    if (runningOnNode.length === 0) {
      if (liveCpu >= 85) return false;
      if (totalRam > 0 && liveRam / totalRam >= 0.90) return false;
      if (analysis.resourceEstimate.requiresGpu && totalVram > 0 && liveVram / totalVram >= 0.90) {
        return false;
      }
      return true;
    }

    const projectedCpu = Math.max(liveCpu, reservedCpu) + analysis.resourceEstimate.cpuPercent;
    const projectedRam = Math.max(liveRam, reservedRam) + analysis.resourceEstimate.ramMB;

    if (projectedCpu > 95) return false;
    if (totalRam > 0 && projectedRam > totalRam * 0.92) return false;

    if (analysis.resourceEstimate.requiresGpu && totalVram > 0) {
      const projectedVram = Math.max(liveVram, reservedVram) + analysis.resourceEstimate.vramMB;
      if (projectedVram > totalVram * 0.95) return false;
    }

    return true;
  }

  private async processSubmittedJob(
    entry: InternalJobEntry,
    fastPass: boolean,
    streamHooks?: {
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    }
  ): Promise<void> {
    const { job } = entry;
    const hosts = this.adapter.listHosts();

    if (hosts.length === 0) {
      job.status = 'failed';
      job.exitCode = 1;
      job.bilingualReportZh = '没有已挂载的 Linux 服务器，无法执行命令。';
      job.bilingualReportEn = 'No mounted Linux servers available to run the command.';
      job.stderr = `${job.bilingualReportZh}\n${job.bilingualReportEn}\n`;
      job.finishedAt = Date.now();
      streamHooks?.onStderr?.(job.stderr);
      this.emitJob(entry);
      this.resolveJobWaiters(entry);
      return;
    }

    // Tier-1 fast-pass query commands bypass Pi Agent and run immediately
    if (fastPass) {
      const target = this.resolveTargetHost(job.requestedNode);
      if (!target) {
        job.status = 'failed';
        job.exitCode = 1;
        job.bilingualReportZh = `未找到目标 Linux 节点: ${job.requestedNode}`;
        job.bilingualReportEn = `Target Linux node not found: ${job.requestedNode}`;
        job.stderr = `${job.bilingualReportZh}\n${job.bilingualReportEn}\n`;
        job.finishedAt = Date.now();
        streamHooks?.onStderr?.(job.stderr);
        this.emitJob(entry);
        this.resolveJobWaiters(entry);
        return;
      }

      job.resolvedNodeId = target.id;
      job.resolvedNodeName = target.name;
      await this.executeJobOnNode(entry, streamHooks);
      return;
    }

    // Tier-2: Analyze with embedded Pi Agent Harness
    if (entry.cancelled) return;
    const activeJobs = this.listJobs().filter(
      (j) => j.id !== job.id && (j.status === 'running' || j.status === 'queued')
    );

    const analysis = await this.piHarness.analyzeCommand({
      providerConfig: this.adapter.getActiveLlmConfig(),
      command: job.command,
      cwd: job.cwd,
      requestedNode: job.requestedNode,
      hosts,
      telemetries: this.adapter.getAllTelemetry(),
      activeJobs,
      readRemoteFileHead: this.adapter.readRemoteFileHead,
      signal: entry.abortController.signal
    });

    if (entry.cancelled) return;

    job.analysis = analysis;
    const target = this.resolveTargetHost(job.requestedNode, analysis.targetNodeId);
    if (!target) {
      job.status = 'failed';
      job.exitCode = 1;
      job.bilingualReportZh = `未找到可执行任务的在线 Linux 节点 (${job.requestedNode})。`;
      job.bilingualReportEn = `No connected Linux node found for target (${job.requestedNode}).`;
      job.stderr = `${job.bilingualReportZh}\n${job.bilingualReportEn}\n`;
      job.finishedAt = Date.now();
      streamHooks?.onStderr?.(job.stderr);
      this.emitJob(entry);
      this.resolveJobWaiters(entry);
      return;
    }

    job.resolvedNodeId = target.id;
    job.resolvedNodeName = target.name;

    // Check GPU mismatch on target node
    const telemetry = this.adapter.getTelemetry(target.id);
    const hasGpu =
      (telemetry ? telemetry.gpus.length : target.gpuNames?.length ?? 0) > 0;

    if (analysis.resourceEstimate.requiresGpu && !hasGpu) {
      job.status = 'probing_gpu';
      job.startedAt = Date.now();
      this.emitJob(entry);

      if (job.source === 'terminal') {
        this.adapter.writeTerminalNotice?.(
          target.id,
          `\r\n\x1b[33m[SSH-Dispatch GPU Guard] 检测到该命令可能需要 GPU，但 ${target.name} 无 GPU，正在探测运行状况...\r\n` +
            `[SSH-Dispatch GPU Guard] Command likely requires GPU, but ${target.name} has no GPU. Probing execution...\x1b[0m\r\n`
        );
      }

      const probe = await probeCommandOnGpulessServer({
        runner: this.adapter,
        hostId: target.id,
        hostName: target.name,
        command: job.command,
        cwd: job.cwd,
        probeTimeoutMs: this.probeTimeoutMs,
        signal: entry.abortController.signal
      });

      if (entry.cancelled) return;

      job.status = 'terminated_gpu_mismatch';
      job.exitCode = probe.exitCode ?? 1;
      job.stdout = probe.stdout;
      job.stderr = probe.combinedReport;
      job.bilingualReportZh = probe.reportZh;
      job.bilingualReportEn = probe.reportEn;
      job.finishedAt = Date.now();

      if (job.source === 'terminal') {
        this.adapter.writeTerminalNotice?.(
          target.id,
          `\r\n\x1b[31m${probe.combinedReport.replace(/\n/g, '\r\n')}\x1b[0m\r\n`
        );
      }
      streamHooks?.onStderr?.(probe.combinedReport + '\n');
      this.emitJob(entry);
      this.resolveJobWaiters(entry);
      return;
    }

    // Check Slurm capacity / queue decision
    if (entry.cancelled) return;
    const fits =
      analysis.decision !== 'QUEUE' &&
      analysis.canCoRunWithExisting &&
      this.hasCapacityForJob(target.id, analysis);

    if (!fits) {
      job.status = 'queued';
      this.queueOrder.push(job.id);
      this.refreshQueuePositions();
      job.bilingualReportZh =
        `[Pi Slurm 排队] 节点 ${target.name} 当前资源饱和，任务已入队 (第 #${job.queuePosition} 位)。` +
        `预计资源需求: ${analysis.resourceEstimate.cpuCores} 核 / ${analysis.resourceEstimate.ramMB}MB RAM / 预计 ${analysis.resourceEstimate.durationLabel}。`;
      job.bilingualReportEn =
        `[Pi Slurm Queued] Node ${target.name} is currently saturated; job queued at position #${job.queuePosition}. ` +
        `Est. resources: ${analysis.resourceEstimate.cpuCores} cores / ${analysis.resourceEstimate.ramMB}MB RAM / est. ${analysis.resourceEstimate.durationLabel}.`;
      if (job.source === 'terminal') {
        this.adapter.writeTerminalNotice?.(
          target.id,
          `\r\n\x1b[33m${job.bilingualReportZh}\r\n${job.bilingualReportEn}\x1b[0m\r\n`
        );
      }
      streamHooks?.onStderr?.(`${job.bilingualReportZh}\n${job.bilingualReportEn}\n`);
      this.emitJob(entry);

      // Wait until dequeued & executed
      await new Promise<void>((resolve) => {
        entry.completionResolvers.push(() => resolve());
      });
      return;
    }

    job.bilingualReportZh = analysis.explanationZh;
    job.bilingualReportEn = analysis.explanationEn;

    if (job.source === 'terminal') {
      this.adapter.writeTerminalNotice?.(
        target.id,
        `\r\n\x1b[36m[Pi Slurm] ${analysis.explanationZh}\r\n[Pi Slurm] ${analysis.explanationEn}\x1b[0m\r\n`
      );
    }

    await this.executeJobOnNode(entry, streamHooks);
  }

  private async executeJobOnNode(
    entry: InternalJobEntry,
    streamHooks?: {
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    }
  ): Promise<void> {
    if (entry.cancelled) return;
    const { job } = entry;
    const nodeId = job.resolvedNodeId!;
    const controller = entry.abortController;
    job.status = 'running';
    job.queuePosition = undefined;
    job.startedAt = Date.now();
    this.emitJob(entry);

    try {
      const res = await this.adapter.execCommand(nodeId, job.command, {
        cwd: job.cwd,
        signal: controller.signal,
        onStdout: (chunk) => {
          job.stdout += chunk;
          streamHooks?.onStdout?.(chunk);
          if (job.source === 'terminal') {
            this.adapter.writeTerminalNotice?.(nodeId, chunk.replace(/\r?\n/g, '\r\n'));
          }
        },
        onStderr: (chunk) => {
          job.stderr += chunk;
          streamHooks?.onStderr?.(chunk);
          if (job.source === 'terminal') {
            this.adapter.writeTerminalNotice?.(
              nodeId,
              `\x1b[31m${chunk.replace(/\r?\n/g, '\r\n')}\x1b[0m`
            );
          }
        }
      });

      if (entry.cancelled || controller.signal.aborted) {
        return;
      }

      if (!job.stdout && res.stdout) job.stdout = res.stdout;
      if (!job.stderr && res.stderr) job.stderr = res.stderr;
      job.exitCode = res.exitCode ?? 0;
      job.status = job.exitCode === 0 ? 'completed' : 'failed';
      job.finishedAt = Date.now();
      if (!job.bilingualReportZh) {
        job.bilingualReportZh =
          job.exitCode === 0
            ? `任务在 ${job.resolvedNodeName} 上执行完成 (退出码 0)。`
            : `任务在 ${job.resolvedNodeName} 上执行失败 (退出码 ${job.exitCode})。`;
        job.bilingualReportEn =
          job.exitCode === 0
            ? `Job completed on ${job.resolvedNodeName} (exit code 0).`
            : `Job failed on ${job.resolvedNodeName} (exit code ${job.exitCode}).`;
      }
      this.emitJob(entry);
      this.resolveJobWaiters(entry);
    } catch (err) {
      if (!entry.cancelled && !controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        job.status = 'failed';
        job.exitCode = 1;
        job.stderr += msg;
        job.bilingualReportZh = `执行出错: ${msg}`;
        job.bilingualReportEn = `Execution error: ${msg}`;
        job.finishedAt = Date.now();
        this.emitJob(entry);
        this.resolveJobWaiters(entry);
      }
    } finally {
      void this.drainQueue();
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.queueOrder.length === 0) return;

    for (let i = 0; i < this.queueOrder.length; i++) {
      const jobId = this.queueOrder[i];
      const entry = this.jobs.get(jobId);
      if (!entry || entry.job.status !== 'queued') {
        this.queueOrder.splice(i, 1);
        i--;
        continue;
      }
      const nodeId = entry.job.resolvedNodeId;
      const analysis = entry.job.analysis;
      if (nodeId && analysis && this.hasCapacityForJob(nodeId, analysis)) {
        this.queueOrder.splice(i, 1);
        this.refreshQueuePositions();
        void this.executeJobOnNode(entry);
        i--;
      }
    }
  }

  private refreshQueuePositions(): void {
    this.queueOrder.forEach((id, idx) => {
      const entry = this.jobs.get(id);
      if (entry && entry.job.status === 'queued') {
        entry.job.queuePosition = idx + 1;
        this.emitJob(entry);
      }
    });
  }

  private resolveJobWaiters(entry: InternalJobEntry): void {
    const waiters = entry.completionResolvers.splice(0, entry.completionResolvers.length);
    for (const w of waiters) w({ ...entry.job });
  }

  private emitJob(entry: InternalJobEntry): void {
    this.adapter.onJobUpdate?.({ ...entry.job });
  }
}
