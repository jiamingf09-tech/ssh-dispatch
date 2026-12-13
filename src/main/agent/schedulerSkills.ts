import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type {
  NodeTelemetry,
  PiSchedulingAnalysis,
  PublicHostInfo,
  ScheduledJob
} from '../../shared/types';

export interface SchedulerSkillContext {
  targetHostId: string;
  hosts: PublicHostInfo[];
  telemetries: NodeTelemetry[];
  activeJobs: ScheduledJob[];
  readRemoteFileHead: (hostId: string, filePath: string, maxLines?: number) => Promise<string>;
  onAnalysisCaptured: (analysis: PiSchedulingAnalysis) => void;
}

export function createSchedulerTools(ctx: SchedulerSkillContext): AgentTool<any>[] {
  const inspectRemoteScriptTool: AgentTool<any> = {
    name: 'inspect_remote_script',
    label: 'Inspect Remote Script',
    description:
      'Read the first 120 lines of a script or config file on a mounted Linux server to determine CPU/RAM/GPU usage (e.g., torch.cuda, deepspeed, workers, batch size).',
    parameters: Type.Object({
      hostId: Type.String({ description: 'Mounted Linux host ID to read from' }),
      filePath: Type.String({ description: 'Path to the script or file referenced in the command' })
    }),
    execute: async (_toolCallId, params: { hostId: string; filePath: string }) => {
      const targetId = params.hostId || ctx.targetHostId;
      const content = await ctx.readRemoteFileHead(targetId, params.filePath, 120);
      return {
        content: [
          {
            type: 'text',
            text: content.trim()
              ? `File ${params.filePath} (head 120 lines):\n${content}`
              : `File ${params.filePath} could not be read or is empty.`
          }
        ],
        details: { hostId: targetId, filePath: params.filePath, bytes: content.length }
      };
    }
  };

  const getClusterResourcesTool: AgentTool<any> = {
    name: 'get_cluster_resources_and_jobs',
    label: 'Get Cluster Resources & Jobs',
    description:
      'Inspect real-time CPU, RAM, load average, GPU availability/VRAM across all mounted Linux servers, and all currently running/queued Slurm jobs.',
    parameters: Type.Object({}),
    execute: async () => {
      const snapshot = ctx.hosts.map((h) => {
        const tel = ctx.telemetries.find((t) => t.hostId === h.id);
        const hostJobs = ctx.activeJobs.filter((j) => j.resolvedNodeId === h.id);
        return {
          hostId: h.id,
          name: h.name,
          arch: h.detectedArch,
          cpuCores: tel?.cpuCores ?? h.cpuCores ?? 1,
          cpuUsedPercent: tel?.cpuPercent ?? 0,
          ramUsedMB: tel?.ramUsedMB ?? 0,
          ramTotalMB: tel?.ramTotalMB ?? h.totalRamMB ?? 0,
          gpus: tel?.gpus ?? [],
          runningOrQueuedJobs: hostJobs.map((j) => ({
            id: j.id,
            status: j.status,
            command: j.command,
            estimate: j.analysis?.resourceEstimate
          }))
        };
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(snapshot, null, 2) }],
        details: snapshot
      };
    }
  };

  const emitSchedulingPlanTool: AgentTool<any> = {
    name: 'emit_scheduling_plan',
    label: 'Emit Scheduling Plan',
    description:
      'Submit the final Slurm resource estimation and scheduling decision in structured form.',
    parameters: Type.Object({
      cpuCores: Type.Number({ description: 'Estimated CPU cores needed' }),
      cpuPercent: Type.Number({ description: 'Estimated CPU utilization percentage (0-100)' }),
      ramMB: Type.Number({ description: 'Estimated RAM needed in MB' }),
      requiresGpu: Type.Boolean({ description: 'True if the command requires or likely uses a GPU' }),
      gpuConfidence: Type.Union([
        Type.Literal('explicit'),
        Type.Literal('likely'),
        Type.Literal('none')
      ]),
      gpuCount: Type.Number({ description: 'Number of GPUs needed (0 if none)' }),
      vramMB: Type.Number({ description: 'Estimated GPU VRAM needed in MB (0 if none)' }),
      estimatedDurationSec: Type.Number({ description: 'Estimated runtime in seconds' }),
      durationLabel: Type.String({ description: 'Human-readable duration estimate, e.g. ~5m' }),
      decision: Type.Union([
        Type.Literal('RUN_NOW'),
        Type.Literal('QUEUE'),
        Type.Literal('ROUTE_NODE'),
        Type.Literal('PROBE_GPU_MISMATCH')
      ]),
      targetNodeId: Type.String({ description: 'Chosen Linux hostId to execute on' }),
      canCoRunWithExisting: Type.Boolean({
        description: 'Whether this task can safely run alongside existing jobs on targetNodeId'
      }),
      explanationZh: Type.String({ description: 'Detailed Chinese scheduling & resource rationale' }),
      explanationEn: Type.String({ description: 'Detailed English scheduling & resource rationale' })
    }),
    execute: async (_toolCallId, params: Record<string, unknown>) => {
      const analysis: PiSchedulingAnalysis = {
        resourceEstimate: {
          cpuCores: Number(params.cpuCores) || 1,
          cpuPercent: Math.min(100, Math.max(1, Number(params.cpuPercent) || 20)),
          ramMB: Math.max(64, Number(params.ramMB) || 512),
          requiresGpu: Boolean(params.requiresGpu),
          gpuConfidence:
            params.gpuConfidence === 'explicit' || params.gpuConfidence === 'likely'
              ? params.gpuConfidence
              : 'none',
          gpuCount: Math.max(0, Number(params.gpuCount) || 0),
          vramMB: Math.max(0, Number(params.vramMB) || 0),
          estimatedDurationSec: Math.max(1, Number(params.estimatedDurationSec) || 60),
          durationLabel: String(params.durationLabel || '~1m')
        },
        decision:
          params.decision === 'QUEUE' ||
          params.decision === 'ROUTE_NODE' ||
          params.decision === 'PROBE_GPU_MISMATCH'
            ? params.decision
            : 'RUN_NOW',
        targetNodeId: String(params.targetNodeId || ctx.targetHostId),
        canCoRunWithExisting: Boolean(params.canCoRunWithExisting),
        explanationZh: String(params.explanationZh || ''),
        explanationEn: String(params.explanationEn || ''),
        source: 'pi_agent'
      };
      ctx.onAnalysisCaptured(analysis);
      return {
        content: [{ type: 'text', text: 'Scheduling plan recorded.' }],
        details: analysis,
        terminate: true
      };
    }
  };

  return [inspectRemoteScriptTool, getClusterResourcesTool, emitSchedulingPlanTool];
}
