import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { NodeTelemetry, PublicHostInfo, ScheduledJob } from '../../shared/types';
import type { SlurmScheduler } from '../scheduler/slurmScheduler';
import { handleMcpHttpRequest } from './mcpServer';

export interface HttpApiDeps {
  isVaultUnlocked: () => boolean;
  getAgentToken: () => string;
  listHosts: () => PublicHostInfo[];
  getTelemetry: (hostId: string) => NodeTelemetry | undefined;
  getConnectedHostIds: () => string[];
  scheduler: SlurmScheduler;
  discoveryFilePath?: string;
}

export class HttpApiServer {
  private server: http.Server | null = null;
  private port = 17880;
  private readonly deps: HttpApiDeps;
  private readonly discoveryFilePath: string;
  private readonly sseClients = new Set<{ jobId: string; res: http.ServerResponse }>();

  constructor(deps: HttpApiDeps) {
    this.deps = deps;
    this.discoveryFilePath =
      deps.discoveryFilePath ?? path.join(os.homedir(), '.ssh-dispatch', 'agent-endpoint.json');
  }

  getPort(): number {
    return this.port;
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  notifyJobUpdate(job: ScheduledJob): void {
    for (const client of this.sseClients) {
      if (client.jobId === job.id) {
        client.res.write(`data: ${JSON.stringify(job)}\n\n`);
      }
    }
  }

  async start(preferredPort = 17880): Promise<number> {
    if (this.server) return this.port;

    const tryListen = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        srv.requestTimeout = 0;
        srv.headersTimeout = 0;
        srv.keepAliveTimeout = 65_000;
        srv.once('error', reject);
        srv.listen(port, '127.0.0.1', () => {
          this.server = srv;
          const addr = srv.address();
          this.port = typeof addr === 'object' && addr ? addr.port : port;
          resolve(this.port);
        });
      });

    try {
      await tryListen(preferredPort);
    } catch {
      await tryListen(0);
    }

    await this.syncDiscoveryFile();
    return this.port;
  }

  async syncDiscoveryFile(): Promise<void> {
    if (!this.server || !this.deps.isVaultUnlocked()) {
      await fs.rm(this.discoveryFilePath, { force: true }).catch(() => undefined);
      return;
    }
    await fs.mkdir(path.dirname(this.discoveryFilePath), { recursive: true });
    await fs.writeFile(
      this.discoveryFilePath,
      JSON.stringify(
        {
          httpUrl: `http://127.0.0.1:${this.port}`,
          mcpUrl: `http://127.0.0.1:${this.port}/mcp`,
          token: this.deps.getAgentToken(),
          updatedAt: new Date().toISOString()
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
  }

  async stop(): Promise<void> {
    for (const c of this.sseClients) {
      c.res.end();
    }
    this.sseClients.clear();
    await fs.rm(this.discoveryFilePath, { force: true }).catch(() => undefined);
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
    this.server = null;
  }

  private readJsonBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? JSON.parse(text) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  private sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    if (!this.deps.isVaultUnlocked()) return false;
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    return Boolean(token && token === this.deps.getAgentToken());
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);

      if (url.pathname === '/api/v1/health' && req.method === 'GET') {
        this.sendJson(res, 200, {
          ok: true,
          unlocked: this.deps.isVaultUnlocked(),
          port: this.port
        });
        return;
      }

      if (!this.deps.isVaultUnlocked()) {
        this.sendJson(res, 423, {
          error: 'SSH-Dispatch vault is locked. Unlock the desktop app first.'
        });
        return;
      }

      if (!this.isAuthorized(req)) {
        this.sendJson(res, 401, { error: 'Unauthorized: invalid or missing Bearer token' });
        return;
      }

      // Streamable HTTP MCP Endpoint
      if (url.pathname === '/mcp') {
        const body = req.method === 'POST' ? await this.readJsonBody(req) : undefined;
        await handleMcpHttpRequest(
          {
            listHosts: this.deps.listHosts,
            getTelemetry: this.deps.getTelemetry,
            getConnectedHostIds: this.deps.getConnectedHostIds,
            scheduler: this.deps.scheduler
          },
          req,
          res,
          body
        );
        return;
      }

      if (url.pathname === '/api/v1/nodes' && req.method === 'GET') {
        const connected = new Set(this.deps.getConnectedHostIds());
        const nodes = this.deps.listHosts().map((h) => ({
          ...h,
          connected: connected.has(h.id),
          telemetry: this.deps.getTelemetry(h.id) ?? null
        }));
        this.sendJson(res, 200, { nodes });
        return;
      }

      if (url.pathname === '/api/v1/jobs' && req.method === 'GET') {
        this.sendJson(res, 200, { jobs: this.deps.scheduler.listJobs() });
        return;
      }

      if (url.pathname === '/api/v1/jobs' && req.method === 'POST') {
        const body = (await this.readJsonBody(req)) as {
          node?: string;
          command?: string;
          cwd?: string;
          wait?: boolean;
          source?: 'http_api' | 'cli';
        };
        if (!body.command || !body.command.trim()) {
          this.sendJson(res, 400, { error: 'Missing required field: command' });
          return;
        }
        const job = await this.deps.scheduler.submitCommand({
          command: body.command,
          requestedNode: body.node || 'auto',
          cwd: body.cwd,
          source: body.source ?? 'http_api',
          wait: body.wait ?? true
        });
        this.sendJson(res, body.wait === false ? 202 : 200, { job });
        return;
      }

      const jobStreamMatch = url.pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/stream$/);
      if (jobStreamMatch && req.method === 'GET') {
        const jobId = jobStreamMatch[1];
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        const client = { jobId, res };
        this.sseClients.add(client);
        const current = this.deps.scheduler.getJob(jobId);
        if (current) {
          res.write(`data: ${JSON.stringify(current)}\n\n`);
        }
        req.on('close', () => {
          this.sseClients.delete(client);
        });
        return;
      }

      const jobCancelMatch = url.pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/cancel$/);
      if (jobCancelMatch && req.method === 'POST') {
        const job = await this.deps.scheduler.cancelJob(jobCancelMatch[1]);
        if (!job) {
          this.sendJson(res, 404, { error: 'Job not found' });
          return;
        }
        this.sendJson(res, 200, { job });
        return;
      }

      const jobGetMatch = url.pathname.match(/^\/api\/v1\/jobs\/([^/]+)$/);
      if (jobGetMatch && req.method === 'GET') {
        const job = this.deps.scheduler.getJob(jobGetMatch[1]);
        if (!job) {
          this.sendJson(res, 404, { error: 'Job not found' });
          return;
        }
        this.sendJson(res, 200, { job });
        return;
      }

      if (jobGetMatch && req.method === 'DELETE') {
        const deleted = await this.deps.scheduler.deleteJob(jobGetMatch[1]);
        if (!deleted) {
          this.sendJson(res, 404, { error: 'Job not found' });
          return;
        }
        this.sendJson(res, 200, { deleted: true });
        return;
      }

      this.sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) {
        this.sendJson(res, 500, {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }
}
