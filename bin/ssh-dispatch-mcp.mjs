#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

async function loadEndpoint() {
  const endpointFile =
    process.env.SSH_DISPATCH_ENDPOINT_FILE ||
    path.join(os.homedir(), '.ssh-dispatch', 'agent-endpoint.json');
  try {
    const raw = await fs.readFile(endpointFile, 'utf8');
    return JSON.parse(raw);
  } catch {
    return {
      httpUrl: process.env.SSH_DISPATCH_URL || 'http://127.0.0.1:17880',
      token: process.env.SSH_DISPATCH_TOKEN || ''
    };
  }
}

async function apiCall(route, init = {}) {
  const { httpUrl, token } = await loadEndpoint();
  const res = await fetch(`${httpUrl}${route}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

const server = new McpServer({
  name: 'ssh-dispatch-mcp-stdio',
  version: '1.0.0'
});

server.registerTool(
  'list_linux_nodes',
  {
    title: 'List Linux Nodes',
    description: 'List all mounted Linux SSH servers and live telemetry.',
    inputSchema: {}
  },
  async () => {
    const data = await apiCall('/api/v1/nodes');
    return { content: [{ type: 'text', text: JSON.stringify(data.nodes, null, 2) }] };
  }
);

server.registerTool(
  'run_scheduled_command',
  {
    title: 'Run Scheduled Command',
    description:
      'Execute a command on a mounted Linux server (or "auto") through SSH-Dispatch Pi Slurm Scheduler and GPU Guard.',
    inputSchema: {
      node: z.string().optional(),
      command: z.string().min(1),
      cwd: z.string().optional(),
      wait: z.boolean().optional()
    }
  },
  async ({ node, command, cwd, wait }) => {
    const data = await apiCall('/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({ node: node || 'auto', command, cwd, wait: wait ?? true })
    });
    const job = data.job;
    return {
      isError: job.status === 'failed' || job.status === 'terminated_gpu_mismatch',
      content: [{ type: 'text', text: JSON.stringify(job, null, 2) }]
    };
  }
);

server.registerTool(
  'list_scheduled_jobs',
  {
    title: 'List Scheduled Jobs',
    description: 'List running, queued, and recent jobs across the cluster.',
    inputSchema: {}
  },
  async () => {
    const data = await apiCall('/api/v1/jobs');
    return { content: [{ type: 'text', text: JSON.stringify(data.jobs, null, 2) }] };
  }
);

server.registerTool(
  'cancel_scheduled_job',
  {
    title: 'Cancel Scheduled Job',
    description: 'Cancel a queued or running job.',
    inputSchema: { jobId: z.string().min(1) }
  },
  async ({ jobId }) => {
    const data = await apiCall(`/api/v1/jobs/${jobId}/cancel`, { method: 'POST' });
    return { content: [{ type: 'text', text: JSON.stringify(data.job, null, 2) }] };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
