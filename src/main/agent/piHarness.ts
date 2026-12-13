import type {
  LlmProviderConfig,
  NodeTelemetry,
  PiSchedulingAnalysis,
  PublicHostInfo,
  ScheduledJob
} from '../../shared/types';
import { buildPiModelsRuntime } from './providerRegistry';
import { createSchedulerTools } from './schedulerSkills';

const GPU_KEYWORDS_REGEX =
  /\b(nvidia-smi|torchrun|deepspeed|vllm|accelerate|cuda|nccl|nvcc|cublas|cudnn|rocm|hipcc|bitsandbytes|flash_attn|triton)\b|--gpus?\b|CUDA_VISIBLE_DEVICES=/i;

const SCRIPT_REF_REGEX =
  /(?:python3?|bash|sh|torchrun|accelerate\s+launch)\s+([^\s;|&"']+\.(?:py|sh))/i;

const SYSTEM_PROMPT = `You are SSH-Dispatch's embedded Pi Slurm Scheduler Agent.
Your job is to analyze compute commands before they execute on mounted Linux servers.
Workflow:
1. Call get_cluster_resources_and_jobs to inspect live CPU, RAM, GPU, and currently running/queued jobs on every mounted Linux node.
2. If the command executes a script file (.py or .sh), call inspect_remote_script to check whether it uses GPU/CUDA (torch.cuda, .to('cuda'), tensorflow, etc.), heavy RAM, or multi-GPU distributed training.
3. Estimate CPU cores, CPU %, RAM (MB), GPU requirement, VRAM (MB), and expected duration.
4. Check if the target node has sufficient headroom to co-run alongside existing jobs.
   - If target is "auto", choose the optimal Linux node (always prefer a GPU node when requiresGpu=true).
   - If a specific node has NO GPU (gpus.length === 0) and requiresGpu=true, set decision="PROBE_GPU_MISMATCH" and targetNodeId to that specific node.
   - If the node is saturated by current usage + running jobs, set decision="QUEUE" and canCoRunWithExisting=false.
   - Otherwise set decision="RUN_NOW" (or "ROUTE_NODE" when routing from "auto") and canCoRunWithExisting=true.
5. MUST finish by calling emit_scheduling_plan with complete Chinese (explanationZh) and English (explanationEn) explanations.`;

export function heuristicAnalyzeCommand(params: {
  command: string;
  requestedNode: string;
  hosts: PublicHostInfo[];
  telemetries: NodeTelemetry[];
  activeJobs: ScheduledJob[];
}): PiSchedulingAnalysis {
  const cmd = params.command;
  const requiresGpu = GPU_KEYWORDS_REGEX.test(cmd);
  const isBuild = /\b(cargo|gcc|g\+\+|clang|cmake|make|ninja|rustc|npm run build|pnpm build|go build)\b/i.test(
    cmd
  );
  const isPythonMl = /\b(python3?|torchrun|accelerate|deepspeed|vllm|train|finetune|eval)\b/i.test(cmd);

  const cpuCores = isBuild ? 4 : isPythonMl ? 2 : 1;
  const cpuPercent = isBuild ? 65 : isPythonMl ? 45 : 25;
  const ramMB = requiresGpu ? 8192 : isBuild ? 4096 : isPythonMl ? 2048 : 1024;
  const vramMB = requiresGpu ? 8192 : 0;
  const estimatedDurationSec = requiresGpu ? 600 : isBuild ? 180 : 120;
  const durationLabel = estimatedDurationSec >= 60 ? `~${Math.round(estimatedDurationSec / 60)}m` : `~${estimatedDurationSec}s`;

  // Pick target node
  let targetHost: PublicHostInfo | undefined;
  if (params.requestedNode !== 'auto') {
    targetHost = params.hosts.find(
      (h) => h.id === params.requestedNode || h.name === params.requestedNode
    );
  }
  if (!targetHost) {
    // Auto route: prefer GPU node if requiresGpu
    const sorted = [...params.hosts].sort((a, b) => {
      const telA = params.telemetries.find((t) => t.hostId === a.id);
      const telB = params.telemetries.find((t) => t.hostId === b.id);
      const gpuA = (telA?.gpus.length ?? a.gpuNames?.length ?? 0) > 0 ? 1 : 0;
      const gpuB = (telB?.gpus.length ?? b.gpuNames?.length ?? 0) > 0 ? 1 : 0;
      if (requiresGpu && gpuA !== gpuB) return gpuB - gpuA;
      return (telA?.cpuPercent ?? 0) - (telB?.cpuPercent ?? 0);
    });
    targetHost = sorted[0];
  }

  const targetNodeId = targetHost?.id ?? params.requestedNode;
  const tel = params.telemetries.find((t) => t.hostId === targetNodeId);
  const runningOnTarget = params.activeJobs.filter(
    (j) => j.resolvedNodeId === targetNodeId && j.status === 'running'
  );
  const reservedCpu = runningOnTarget.reduce(
    (acc, j) => acc + (j.analysis?.resourceEstimate.cpuPercent ?? 20),
    0
  );
  const reservedRam = runningOnTarget.reduce(
    (acc, j) => acc + (j.analysis?.resourceEstimate.ramMB ?? 512),
    0
  );
  const totalRam = tel?.ramTotalMB || targetHost?.totalRamMB || 16384;
  const projectedCpu = Math.max(tel?.cpuPercent ?? 0, reservedCpu) + cpuPercent;
  const projectedRam = Math.max(tel?.ramUsedMB ?? 0, reservedRam) + ramMB;

  const hasGpu = (tel?.gpus.length ?? targetHost?.gpuNames?.length ?? 0) > 0;
  let decision: PiSchedulingAnalysis['decision'] =
    params.requestedNode === 'auto' ? 'ROUTE_NODE' : 'RUN_NOW';
  let canCoRunWithExisting = true;

  if (requiresGpu && !hasGpu && params.requestedNode !== 'auto') {
    decision = 'PROBE_GPU_MISMATCH';
  } else if (projectedCpu > 90 || (totalRam > 0 && projectedRam > totalRam * 0.9)) {
    decision = 'QUEUE';
    canCoRunWithExisting = false;
  }

  return {
    resourceEstimate: {
      cpuCores,
      cpuPercent,
      ramMB,
      requiresGpu,
      gpuConfidence: requiresGpu ? 'likely' : 'none',
      gpuCount: requiresGpu ? 1 : 0,
      vramMB,
      estimatedDurationSec,
      durationLabel
    },
    decision,
    targetNodeId,
    canCoRunWithExisting,
    explanationZh: `启发式分析: 预计占用 ${cpuCores} 核 (${cpuPercent}% CPU), ${ramMB}MB 内存${requiresGpu ? `, 需要 GPU (${vramMB}MB 显存)` : ''}, 预计耗时 ${durationLabel}。目标节点 ${targetHost?.name ?? targetNodeId} 当前决策: ${decision}。`,
    explanationEn: `Heuristic analysis: Estimated ${cpuCores} cores (${cpuPercent}% CPU), ${ramMB}MB RAM${requiresGpu ? `, requires GPU (${vramMB}MB VRAM)` : ''}, est. duration ${durationLabel}. Target ${targetHost?.name ?? targetNodeId}, decision: ${decision}.`,
    source: 'heuristic_fallback'
  };
}

export class PiSchedulerHarness {
  async analyzeCommand(params: {
    providerConfig?: LlmProviderConfig;
    command: string;
    cwd?: string;
    requestedNode: string;
    hosts: PublicHostInfo[];
    telemetries: NodeTelemetry[];
    activeJobs: ScheduledJob[];
    readRemoteFileHead: (hostId: string, filePath: string, maxLines?: number) => Promise<string>;
    signal?: AbortSignal;
  }): Promise<PiSchedulingAnalysis> {
    const fallback = heuristicAnalyzeCommand(params);

    if (params.signal?.aborted) {
      return fallback;
    }

    if (!params.providerConfig || !params.providerConfig.apiKey.trim()) {
      return fallback;
    }

    try {
      const [{ Agent }, { models, model }] = await Promise.all([
        import('@earendil-works/pi-agent-core'),
        buildPiModelsRuntime(params.providerConfig)
      ]);
      let capturedAnalysis: PiSchedulingAnalysis | null = null;

      const defaultHostId =
        params.requestedNode !== 'auto'
          ? params.hosts.find(
              (h) => h.id === params.requestedNode || h.name === params.requestedNode
            )?.id ?? fallback.targetNodeId
          : fallback.targetNodeId;

      const tools = createSchedulerTools({
        targetHostId: defaultHostId,
        hosts: params.hosts,
        telemetries: params.telemetries,
        activeJobs: params.activeJobs,
        readRemoteFileHead: params.readRemoteFileHead,
        onAnalysisCaptured: (analysis) => {
          capturedAnalysis = analysis;
        }
      });

      // Optionally pre-read local script reference to enrich context even if model skips tool call
      let scriptHint = '';
      const scriptMatch = params.command.match(SCRIPT_REF_REGEX);
      if (scriptMatch?.[1] && defaultHostId) {
        try {
          const head = await params.readRemoteFileHead(defaultHostId, scriptMatch[1], 80);
          if (head.trim()) {
            scriptHint = `\nPre-inspected script (${scriptMatch[1]}):\n\`\`\`\n${head.slice(0, 2500)}\n\`\`\``;
          }
        } catch {
          // ignore
        }
      }

      const agent = new Agent({
        initialState: {
          systemPrompt: SYSTEM_PROMPT,
          model,
          tools
        },
        streamFn: models.streamSimple.bind(models),
        getApiKey: async () => params.providerConfig?.apiKey
      });

      const promptText = [
        `Requested target: ${params.requestedNode}`,
        `Working directory: ${params.cwd || '~'}`,
        `Command: ${params.command}`,
        scriptHint,
        `Analyze resource requirements, inspect cluster state, and call emit_scheduling_plan.`
      ]
        .filter(Boolean)
        .join('\n');

      const onAbort = () => {
        try {
          agent.abort();
        } catch {
          // ignore
        }
      };
      if (params.signal?.aborted) {
        return fallback;
      }
      params.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        await Promise.race([
          agent.prompt(promptText),
          new Promise<never>((_, reject) => {
            const timeout = setTimeout(() => reject(new Error('Pi Agent analysis timeout')), 20_000);
            params.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timeout);
                reject(new Error('Pi Agent analysis aborted'));
              },
              { once: true }
            );
          })
        ]);
      } finally {
        params.signal?.removeEventListener('abort', onAbort);
      }

      if (capturedAnalysis) {
        return capturedAnalysis;
      }

      return fallback;
    } catch {
      return fallback;
    }
  }
}
