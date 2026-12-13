import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { NodeTelemetry, PublicHostInfo, ScheduledJob } from '../../shared/types';
import type { SlurmScheduler } from '../scheduler/slurmScheduler';

export interface McpBridgeDeps {
  listHosts: () => PublicHostInfo[];
  getTelemetry: (hostId: string) => NodeTelemetry | undefined;
  getConnectedHostIds: () => string[];
  scheduler: SlurmScheduler;
}

export function createSshDispatchMcpServer(deps: McpBridgeDeps): McpServer {
  const server = new McpServer({
    name: 'ssh-dispatch-scheduler',
    version: '1.0.0'
  });

  server.registerTool(
    'list_linux_nodes',
    {
      title: 'List Linux Nodes',
      description:
        'List all mounted Linux SSH servers, their hardware specs (CPU/RAM/GPU), live utilization telemetry, and connection status.',
      inputSchema: {}
    },
    async () => {
      const connected = new Set(deps.getConnectedHostIds());
      const nodes = deps.listHosts().map((h) => ({
        id: h.id,
        name: h.name,
        host: h.host,
        port: h.port,
        arch: h.detectedArch,
        os: h.osPrettyName || h.detectedOs,
        connected: connected.has(h.id),
        cpuCores: h.cpuCores,
        totalRamMB: h.totalRamMB,
        gpuNames: h.gpuNames ?? [],
        telemetry: deps.getTelemetry(h.id) ?? null
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify(nodes, null, 2) }]
      };
    }
  );

  server.registerTool(
    'run_scheduled_command',
    {
      title: 'Run Scheduled Command',
      description:
        'Execute a shell command on a mounted Linux server (or "auto" to pick the best server) through SSH-Dispatch Pi Slurm Scheduler and GPU Guard. Returns stdout, stderr, exitCode, and bilingual diagnostic reports.',
      inputSchema: {
        node: z
          .string()
          .optional()
          .describe('Target Linux node name or ID, or "auto" for automatic Pi cluster routing'),
        command: z.string().min(1).describe('Shell command to execute'),
        cwd: z.string().optional().describe('Optional working directory on the remote server'),
        wait: z
          .boolean()
          .optional()
          .describe('Wait for command completion (default true)')
      }
    },
    async ({ node, command, cwd, wait }) => {
      const job: ScheduledJob = await deps.scheduler.submitCommand({
        requestedNode: node || 'auto',
        command,
        cwd,
        source: 'mcp',
        wait: wait ?? true
      });

      return {
        isError: job.status === 'failed' || job.status === 'terminated_gpu_mismatch',
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                jobId: job.id,
                status: job.status,
                node: job.resolvedNodeName || job.resolvedNodeId,
                tier: job.tier,
                exitCode: job.exitCode,
                bilingualReportZh: job.bilingualReportZh,
                bilingualReportEn: job.bilingualReportEn,
                analysis: job.analysis,
                stdout: job.stdout,
                stderr: job.stderr
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.registerTool(
    'list_scheduled_jobs',
    {
      title: 'List Scheduled Jobs',
      description: 'Inspect running, queued, and completed jobs in the SSH-Dispatch Slurm queue.',
      inputSchema: {}
    },
    async () => {
      const jobs = deps.scheduler.listJobs().slice(0, 50);
      return {
        content: [{ type: 'text', text: JSON.stringify(jobs, null, 2) }]
      };
    }
  );

  server.registerTool(
    'cancel_scheduled_job',
    {
      title: 'Cancel Scheduled Job',
      description: 'Cancel a queued or running job by its jobId.',
      inputSchema: {
        jobId: z.string().min(1).describe('ID of the scheduled job to cancel')
      }
    },
    async ({ jobId }) => {
      const cancelled = await deps.scheduler.cancelJob(jobId);
      if (!cancelled) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Job ${jobId} not found.` }]
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(cancelled, null, 2) }]
      };
    }
  );

  return server;
}

export async function handleMcpHttpRequest(
  deps: McpBridgeDeps,
  req: IncomingMessage,
  res: ServerResponse,
  parsedBody?: unknown
): Promise<void> {
  const server = createSshDispatchMcpServer(deps);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}
