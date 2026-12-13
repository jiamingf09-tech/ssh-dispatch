#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const TERMINAL_STATUSES = new Set([
  'completed',
  'failed',
  'terminated_gpu_mismatch',
  'cancelled'
]);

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

async function apiFetch(baseUrl, token, route, init = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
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

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const { httpUrl, token } = await loadEndpoint();

  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`SSH-Dispatch CLI for Worker Agents
Usage:
  ssh-dispatch nodes
  ssh-dispatch exec [--node <name|auto>] [--cwd <dir>] "<command>"
  ssh-dispatch queue
  ssh-dispatch cancel <jobId>`);
    process.exit(0);
  }

  if (cmd === 'nodes') {
    const data = await apiFetch(httpUrl, token, '/api/v1/nodes');
    console.log(JSON.stringify(data.nodes, null, 2));
    return;
  }

  if (cmd === 'queue') {
    const data = await apiFetch(httpUrl, token, '/api/v1/jobs');
    console.log(JSON.stringify(data.jobs, null, 2));
    return;
  }

  if (cmd === 'cancel') {
    const jobId = args[1];
    if (!jobId) throw new Error('Missing <jobId>');
    const data = await apiFetch(httpUrl, token, `/api/v1/jobs/${jobId}/cancel`, { method: 'POST' });
    console.log(JSON.stringify(data.job, null, 2));
    return;
  }

  if (cmd === 'exec') {
    let node = 'auto';
    let cwd;
    const rest = [];
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--node' && args[i + 1]) {
        node = args[++i];
      } else if (args[i] === '--cwd' && args[i + 1]) {
        cwd = args[++i];
      } else {
        rest.push(args[i]);
      }
    }
    const command = rest.join(' ').trim();
    if (!command) throw new Error('Missing command string');

    // Submit asynchronously so multi-hour jobs never hit HTTP headersTimeout
    const submitRes = await apiFetch(httpUrl, token, '/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({ node, cwd, command, wait: false, source: 'cli' })
    });
    let job = submitRes.job;
    let outLen = 0;
    let errLen = 0;
    let lastStatus = '';
    let cancelling = false;

    const flushOutput = (currentJob) => {
      if (currentJob.stdout && currentJob.stdout.length > outLen) {
        process.stdout.write(currentJob.stdout.slice(outLen));
        outLen = currentJob.stdout.length;
      }
      if (currentJob.stderr && currentJob.stderr.length > errLen) {
        process.stderr.write(currentJob.stderr.slice(errLen));
        errLen = currentJob.stderr.length;
      }
      if (currentJob.status !== lastStatus) {
        lastStatus = currentJob.status;
        if (currentJob.tier === 'compute' && currentJob.status === 'queued') {
          process.stderr.write(
            `[SSH-Dispatch] Job ${currentJob.id} queued (#${currentJob.queuePosition ?? '?'}) on ${currentJob.resolvedNodeName || node}...\n`
          );
        }
      }
    };

    const handleSig = async () => {
      if (cancelling) return;
      cancelling = true;
      try {
        await apiFetch(httpUrl, token, `/api/v1/jobs/${job.id}/cancel`, { method: 'POST' });
      } catch {
        // ignore
      }
      process.exit(130);
    };
    process.on('SIGINT', () => void handleSig());
    process.on('SIGTERM', () => void handleSig());

    flushOutput(job);
    while (!TERMINAL_STATUSES.has(job.status)) {
      await new Promise((r) => setTimeout(r, 400));
      const pollRes = await apiFetch(httpUrl, token, `/api/v1/jobs/${job.id}`);
      job = pollRes.job;
      flushOutput(job);
    }

    process.exit(job.exitCode ?? (job.status === 'completed' ? 0 : 1));
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(`[ssh-dispatch CLI error] ${err.message}`);
  process.exit(1);
});
