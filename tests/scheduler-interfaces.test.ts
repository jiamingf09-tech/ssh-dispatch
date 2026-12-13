import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { Client as Ssh2Client } from 'ssh2';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SlurmScheduler } from '../src/main/scheduler/slurmScheduler';
import { HttpApiServer } from '../src/main/interfaces/httpApiServer';
import { SshProxyServer } from '../src/main/interfaces/sshProxyServer';
import { inferContextWindow, DEEPSEEK_CONTEXT_WINDOW } from '../src/main/agent/providerRegistry';
import type { NodeTelemetry, PublicHostInfo } from '../src/shared/types';

const execFileAsync = promisify(execFile);

function generateRsaPem(): string {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey;
}

describe('Slurm Scheduler, DeepSeek 1M Context & All 3 External Agent Interfaces', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('enforces 1M context window specifically on DeepSeek models and accurate per-model windows on OpenAI/Anthropic', () => {
    expect(inferContextWindow('deepseek', 'deepseek-chat')).toBe(DEEPSEEK_CONTEXT_WINDOW);
    expect(inferContextWindow('deepseek', 'deepseek-reasoner')).toBe(1_000_000);
    expect(inferContextWindow('openai', 'gpt-4o')).toBe(128_000);
    expect(inferContextWindow('anthropic', 'claude-sonnet-4-20250514')).toBe(200_000);
  });

  it('routes GPU jobs to GPU node, queues when saturated, and serves HTTP/CLI, MCP, and Local SSH Proxy', async () => {
    const hosts: PublicHostInfo[] = [
      {
        id: 'cpu-node',
        name: 'cpu-node',
        host: '10.0.0.1',
        port: 22,
        username: 'ubuntu',
        authMethod: 'password',
        hasSudoPassword: true,
        detectedOs: 'Linux',
        detectedArch: 'x86_64',
        cpuCores: 8,
        totalRamMB: 16384,
        gpuNames: [],
        smartIntercept: true,
        autoConnect: true,
        createdAt: new Date().toISOString()
      },
      {
        id: 'gpu-node',
        name: 'gpu-node',
        host: '10.0.0.2',
        port: 22,
        username: 'ubuntu',
        authMethod: 'password',
        hasSudoPassword: true,
        detectedOs: 'Linux',
        detectedArch: 'x86_64',
        cpuCores: 16,
        totalRamMB: 65536,
        gpuNames: ['NVIDIA A100'],
        smartIntercept: true,
        autoConnect: true,
        createdAt: new Date().toISOString()
      }
    ];

    const telemetries: Record<string, NodeTelemetry> = {
      'cpu-node': {
        hostId: 'cpu-node',
        timestamp: Date.now(),
        cpuCores: 8,
        cpuPercent: 10,
        ramUsedMB: 2048,
        ramTotalMB: 16384,
        loadAvg1m: 0.2,
        loadAvg5m: 0.2,
        loadAvg15m: 0.2,
        gpus: []
      },
      'gpu-node': {
        hostId: 'gpu-node',
        timestamp: Date.now(),
        cpuCores: 16,
        cpuPercent: 15,
        ramUsedMB: 4096,
        ramTotalMB: 65536,
        loadAvg1m: 0.3,
        loadAvg5m: 0.3,
        loadAvg15m: 0.3,
        gpus: [
          {
            index: 0,
            name: 'NVIDIA A100',
            utilizationPercent: 5,
            memoryUsedMB: 512,
            memoryTotalMB: 40960
          }
        ]
      }
    };

    const executedOn: Array<{ hostId: string; cmd: string }> = [];

    const scheduler = new SlurmScheduler({
      listHosts: () => hosts,
      getConnectedHostIds: () => ['cpu-node', 'gpu-node'],
      getTelemetry: (id) => telemetries[id],
      getAllTelemetry: () => Object.values(telemetries),
      getActiveLlmConfig: () => undefined,
      execCommand: async (hostId, command, opts) => {
        executedOn.push({ hostId, cmd: command });
        if (command.includes('sleep-job')) {
          await new Promise((r) => setTimeout(r, 250));
        }
        const out = `[${hostId}] OK: ${command}\n`;
        opts?.onStdout?.(out);
        return { stdout: out, stderr: '', exitCode: 0 };
      },
      readRemoteFileHead: async () => ''
    });
    cleanups.push(async () => scheduler.dispose());

    // 1. Test Slurm queue saturation + auto-drain
    // job1 (45% est) fits at 40% live CPU (40 + 45 = 85 <= 92) and starts running
    telemetries['cpu-node'].cpuPercent = 40;
    const job1 = scheduler.submitCommand({
      requestedNode: 'cpu-node',
      command: 'python sleep-job-1.py',
      source: 'terminal',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));
    // Raise live CPU to 55% while job1 runs -> job2 (45% est -> 55+45=100 > 92) must queue
    telemetries['cpu-node'].cpuPercent = 55;
    const job2 = scheduler.submitCommand({
      requestedNode: 'cpu-node',
      command: 'python sleep-job-2.py',
      source: 'terminal',
      wait: true
    });
    await new Promise((r) => setTimeout(r, 30));
    const queuedList = scheduler.listJobs();
    expect(queuedList.some((j) => j.status === 'queued')).toBe(true);

    // Lower live cpuPercent after job1 finishes so queued job2 drains cleanly
    await job1;
    telemetries['cpu-node'].cpuPercent = 10;
    const doneJob2 = await job2;
    expect(doneJob2.status).toBe('completed');

    // 2. Start HTTP API + MCP Server + Local SSH Proxy
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sshd-iface-test-'));
    const discoveryFile = path.join(tmpDir, 'agent-endpoint.json');
    const token = 'test-agent-bearer-token-123';

    const httpServer = new HttpApiServer({
      isVaultUnlocked: () => true,
      getAgentToken: () => token,
      listHosts: () => hosts,
      getTelemetry: (id) => telemetries[id],
      getConnectedHostIds: () => ['cpu-node', 'gpu-node'],
      scheduler,
      discoveryFilePath: discoveryFile
    });
    const httpPort = await httpServer.start(0);
    cleanups.push(async () => {
      await httpServer.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const sshProxy = new SshProxyServer({
      isVaultUnlocked: () => true,
      getAgentToken: () => token,
      getHostKeyPem: generateRsaPem,
      getAuthorizedKeys: () => [],
      scheduler
    });
    const sshPort = await sshProxy.start(0);
    cleanups.push(async () => sshProxy.stop());

    // Interface A: HTTP API + CLI
    const httpRes = await fetch(`http://127.0.0.1:${httpPort}/api/v1/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        node: 'auto',
        command: 'torchrun train_a100.py',
        wait: true
      })
    });
    expect(httpRes.status).toBe(200);
    const httpJson = (await httpRes.json()) as { job: { resolvedNodeId: string; status: string } };
    expect(httpJson.job.resolvedNodeId).toBe('gpu-node');
    expect(httpJson.job.status).toBe('completed');

    // CLI invocation via bin/ssh-dispatch.mjs
    const cliOut = await execFileAsync(
      process.execPath,
      [path.resolve(process.cwd(), 'bin/ssh-dispatch.mjs'), 'exec', '--node', 'cpu-node', 'ls -la'],
      {
        env: {
          ...process.env,
          SSH_DISPATCH_ENDPOINT_FILE: discoveryFile
        }
      }
    );
    expect(cliOut.stdout).toContain('[cpu-node] OK: ls -la');

    // Interface B: Real MCP Client over StreamableHTTP
    const mcpTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${httpPort}/mcp`),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${token}` }
        }
      }
    );
    const mcpClient = new McpClient({ name: 'test-worker-agent', version: '1.0.0' });
    await mcpClient.connect(mcpTransport);
    const nodesToolRes = await mcpClient.callTool({ name: 'list_linux_nodes', arguments: {} });
    const nodesText = (nodesToolRes.content as Array<{ text: string }>)[0].text;
    expect(nodesText).toContain('NVIDIA A100');

    const runToolRes = await mcpClient.callTool({
      name: 'run_scheduled_command',
      arguments: { node: 'auto', command: 'nvidia-smi' }
    });
    expect((runToolRes.content as Array<{ text: string }>)[0].text).toContain('completed');
    await mcpClient.close();

    // Interface C: Real ssh2.Client connecting to Local SSH Proxy (:2222) as auto@127.0.0.1
    const sshOutput = await new Promise<string>((resolve, reject) => {
      const client = new Ssh2Client();
      client.on('ready', () => {
        client.exec('deepspeed train_proxy.py', (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          let out = '';
          stream.on('data', (d: Buffer) => {
            out += d.toString('utf8');
          });
          stream.on('close', (code: number) => {
            client.end();
            if (code !== 0) reject(new Error(`Unexpected exit code ${code}`));
            else resolve(out);
          });
        });
      });
      client.on('error', reject);
      client.connect({
        host: '127.0.0.1',
        port: sshPort,
        username: 'auto',
        password: token
      });
    });

    expect(sshOutput).toContain('[gpu-node] OK: deepspeed train_proxy.py');
    expect(executedOn.some((e) => e.hostId === 'gpu-node' && e.cmd === 'deepspeed train_proxy.py')).toBe(
      true
    );
  });
});
