import http from 'node:http';
import crypto from 'node:crypto';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from '@simplewebauthn/server';
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture
} from '@simplewebauthn/server';

export interface PasskeyCredentialInfo {
  id: string;
  label: string;
  credentialId: string;
  publicKeyBase64Url: string;
  counter: number;
  transports?: string[];
}

export interface PasskeyCeremonyCallbacks {
  listCredentials: () => PasskeyCredentialInfo[];
  onRegistered: (record: {
    label: string;
    credentialId: string;
    publicKeyBase64Url: string;
    counter: number;
    transports?: string[];
    replacePasskeyId?: string;
  }) => Promise<void>;
  onAuthenticated: (credentialId: string, newCounter: number, mode: 'unlock' | 'admin') => Promise<void>;
}

interface PendingTicket {
  id: string;
  mode: 'register' | 'authenticate';
  authPurpose: 'unlock' | 'admin';
  label: string;
  replacePasskeyId?: string;
  challenge?: string;
  expiresAt: number;
  resolve: (result: { ok: boolean; error?: string }) => void;
}

export class PasskeyLoopbackServer {
  private server: http.Server | null = null;
  private port = 17881;
  private readonly tickets = new Map<string, PendingTicket>();
  private readonly callbacks: PasskeyCeremonyCallbacks;

  constructor(callbacks: PasskeyCeremonyCallbacks) {
    this.callbacks = callbacks;
  }

  getOrigin(): string {
    return `http://localhost:${this.port}`;
  }

  getRpId(): string {
    return 'localhost';
  }

  async start(preferredPort = 17881): Promise<number> {
    if (this.server) return this.port;

    const tryListen = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        srv.once('error', (err) => reject(err));
        srv.listen(port, '127.0.0.1', () => {
          this.server = srv;
          const addr = srv.address();
          this.port = typeof addr === 'object' && addr ? addr.port : port;
          resolve(this.port);
        });
      });

    try {
      return await tryListen(preferredPort);
    } catch {
      return await tryListen(0);
    }
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
    this.server = null;
  }

  createCeremonyTicket(params: {
    mode: 'register' | 'authenticate';
    authPurpose?: 'unlock' | 'admin';
    label?: string;
    replacePasskeyId?: string;
  }): { ticketId: string; url: string; promise: Promise<{ ok: boolean; error?: string }> } {
    const ticketId = crypto.randomBytes(16).toString('hex');
    let resolveFn!: (result: { ok: boolean; error?: string }) => void;
    const promise = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      resolveFn = resolve;
    });

    this.tickets.set(ticketId, {
      id: ticketId,
      mode: params.mode,
      authPurpose: params.authPurpose ?? 'unlock',
      label: params.label ?? '1Password Passkey',
      replacePasskeyId: params.replacePasskeyId,
      expiresAt: Date.now() + 5 * 60_000,
      resolve: resolveFn
    });

    const url = `${this.getOrigin()}/auth/passkey?ticket=${ticketId}&mode=${params.mode}`;
    return { ticketId, url, promise };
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

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const parsed = new URL(req.url || '/', this.getOrigin());
      if (parsed.pathname === '/auth/passkey' && req.method === 'GET') {
        const ticketId = parsed.searchParams.get('ticket') || '';
        const ticket = this.tickets.get(ticketId);
        if (!ticket || ticket.expiresAt < Date.now()) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Invalid or expired Passkey ceremony ticket.</h2>');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(this.renderCeremonyHtml(ticket));
        return;
      }

      if (parsed.pathname === '/api/passkey/options' && req.method === 'POST') {
        const body = (await this.readJsonBody(req)) as { ticketId?: string };
        const ticket = body.ticketId ? this.tickets.get(body.ticketId) : undefined;
        if (!ticket || ticket.expiresAt < Date.now()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid or expired ticket' }));
          return;
        }

        if (ticket.mode === 'register') {
          const existing = this.callbacks.listCredentials();
          const options = await generateRegistrationOptions({
            rpName: 'SSH-Dispatch Vault',
            rpID: this.getRpId(),
            userName: `vault-${ticket.label.replace(/\s+/g, '-').toLowerCase()}`,
            userDisplayName: `SSH-Dispatch (${ticket.label})`,
            attestationType: 'none',
            authenticatorSelection: {
              residentKey: 'preferred',
              userVerification: 'preferred'
            },
            excludeCredentials: existing
              .filter((c) => c.id !== ticket.replacePasskeyId)
              .map((c) => ({
                id: c.credentialId,
                transports: c.transports as AuthenticatorTransportFuture[] | undefined
              }))
          });
          ticket.challenge = options.challenge;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ mode: 'register', options }));
          return;
        } else {
          const creds = this.callbacks.listCredentials();
          const options = await generateAuthenticationOptions({
            rpID: this.getRpId(),
            userVerification: 'preferred',
            allowCredentials: creds.map((c) => ({
              id: c.credentialId,
              transports: c.transports as AuthenticatorTransportFuture[] | undefined
            }))
          });
          ticket.challenge = options.challenge;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ mode: 'authenticate', options }));
          return;
        }
      }

      if (parsed.pathname === '/api/passkey/verify' && req.method === 'POST') {
        const body = (await this.readJsonBody(req)) as {
          ticketId?: string;
          response?: RegistrationResponseJSON | AuthenticationResponseJSON;
        };
        const ticket = body.ticketId ? this.tickets.get(body.ticketId) : undefined;
        if (!ticket || !ticket.challenge || !body.response) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing challenge or response' }));
          return;
        }

        if (ticket.mode === 'register') {
          const verification = await verifyRegistrationResponse({
            response: body.response as RegistrationResponseJSON,
            expectedChallenge: ticket.challenge,
            expectedOrigin: this.getOrigin(),
            expectedRPID: this.getRpId(),
            requireUserVerification: false
          });
          if (!verification.verified || !verification.registrationInfo) {
            ticket.resolve({ ok: false, error: 'Registration verification failed' });
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Verification failed' }));
            return;
          }
          const { credential } = verification.registrationInfo;
          await this.callbacks.onRegistered({
            label: ticket.label,
            credentialId: credential.id,
            publicKeyBase64Url: Buffer.from(credential.publicKey).toString('base64url'),
            counter: credential.counter,
            transports: credential.transports,
            replacePasskeyId: ticket.replacePasskeyId
          });
          this.tickets.delete(ticket.id);
          ticket.resolve({ ok: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        } else {
          const authResp = body.response as AuthenticationResponseJSON;
          const cred = this.callbacks
            .listCredentials()
            .find((c) => c.credentialId === authResp.id);
          if (!cred) {
            ticket.resolve({ ok: false, error: 'Unknown passkey credential' });
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Unknown passkey credential' }));
            return;
          }
          const verification = await verifyAuthenticationResponse({
            response: authResp,
            expectedChallenge: ticket.challenge,
            expectedOrigin: this.getOrigin(),
            expectedRPID: this.getRpId(),
            requireUserVerification: false,
            credential: {
              id: cred.credentialId,
              publicKey: new Uint8Array(Buffer.from(cred.publicKeyBase64Url, 'base64url')),
              counter: cred.counter,
              transports: cred.transports as AuthenticatorTransportFuture[] | undefined
            }
          });
          if (!verification.verified) {
            ticket.resolve({ ok: false, error: 'Authentication signature invalid' });
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Signature verification failed' }));
            return;
          }
          await this.callbacks.onAuthenticated(
            cred.credentialId,
            verification.authenticationInfo.newCounter,
            ticket.authPurpose
          );
          this.tickets.delete(ticket.id);
          ticket.resolve({ ok: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  }

  private renderCeremonyHtml(ticket: PendingTicket): string {
    const isReg = ticket.mode === 'register';
    const title = isReg
      ? '绑定 1Password Passkey 到 SSH-Dispatch 保险箱'
      : '使用 1Password Passkey 解锁 SSH-Dispatch';
    const subtitle = isReg
      ? 'Click below to save a Passkey into 1Password or Apple Passkeys.'
      : 'Click below to authenticate with your saved 1Password Passkey.';

    return `<!doctype html>
<html lang="zh">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #090d16; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
    .card { width: 440px; background: #111827; border: 1px solid #1f2937; border-radius: 16px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
    h1 { font-size: 18px; margin: 0 0 8px; color: #f8fafc; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.5; margin: 0 0 20px; }
    button { width: 100%; padding: 12px 16px; border: 0; border-radius: 10px; background: #2563eb; color: #fff; font-weight: 600; font-size: 14px; cursor: pointer; }
    button:hover { background: #1d4ed8; }
    .status { margin-top: 14px; font-size: 13px; min-height: 20px; color: #38bdf8; word-break: break-word; }
    .err { color: #f87171; }
    .ok { color: #34d399; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🔑 ${title}</h1>
    <p>${subtitle}</p>
    <button id="go">${isReg ? '保存 Passkey 到 1Password / Save Passkey' : '立即使用 Passkey 验证 / Authenticate'}</button>
    <div id="status" class="status"></div>
  </div>
  <script>
    function b64uToBuf(val) {
      const pad = '='.repeat((4 - (val.length % 4)) % 4);
      const b64 = (val + pad).replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes.buffer;
    }
    function bufToB64u(buf) {
      const bytes = new Uint8Array(buf);
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }
    const statusEl = document.getElementById('status');
    async function run() {
      statusEl.className = 'status';
      statusEl.textContent = '正在唤起 1Password / 系统 Passkey... / Waiting for authenticator...';
      try {
        const optRes = await fetch('/api/passkey/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticketId: '${ticket.id}' })
        });
        const optData = await optRes.json();
        if (!optRes.ok) throw new Error(optData.error || 'Failed to get options');
        let credentialResp;
        if (optData.mode === 'register') {
          const pub = optData.options;
          pub.challenge = b64uToBuf(pub.challenge);
          pub.user.id = b64uToBuf(pub.user.id);
          if (pub.excludeCredentials) {
            pub.excludeCredentials = pub.excludeCredentials.map(c => ({ ...c, id: b64uToBuf(c.id) }));
          }
          const cred = await navigator.credentials.create({ publicKey: pub });
          credentialResp = {
            id: cred.id,
            rawId: bufToB64u(cred.rawId),
            type: cred.type,
            clientExtensionResults: cred.getClientExtensionResults(),
            response: {
              clientDataJSON: bufToB64u(cred.response.clientDataJSON),
              attestationObject: bufToB64u(cred.response.attestationObject),
              transports: cred.response.getTransports ? cred.response.getTransports() : []
            }
          };
        } else {
          const pub = optData.options;
          pub.challenge = b64uToBuf(pub.challenge);
          if (pub.allowCredentials) {
            pub.allowCredentials = pub.allowCredentials.map(c => ({ ...c, id: b64uToBuf(c.id) }));
          }
          const cred = await navigator.credentials.get({ publicKey: pub });
          credentialResp = {
            id: cred.id,
            rawId: bufToB64u(cred.rawId),
            type: cred.type,
            clientExtensionResults: cred.getClientExtensionResults(),
            response: {
              clientDataJSON: bufToB64u(cred.response.clientDataJSON),
              authenticatorData: bufToB64u(cred.response.authenticatorData),
              signature: bufToB64u(cred.response.signature),
              userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : undefined
            }
          };
        }
        const verRes = await fetch('/api/passkey/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticketId: '${ticket.id}', response: credentialResp })
        });
        const verData = await verRes.json();
        if (!verRes.ok || !verData.ok) throw new Error(verData.error || 'Verification failed');
        statusEl.className = 'status ok';
        statusEl.textContent = '✅ 验证成功！已自动同步回 SSH-Dispatch，您可以关闭此标签页。 / Verified! Synced back to SSH-Dispatch; you may close this tab.';
        const btn = document.getElementById('go');
        if (btn) { btn.disabled = true; btn.style.opacity = '0.5'; }
        setTimeout(() => { try { window.close(); } catch {} }, 400);
      } catch (e) {
        statusEl.className = 'status err';
        statusEl.textContent = '❌ ' + (e && e.message ? e.message : String(e));
      }
    }
    document.getElementById('go').addEventListener('click', run);
  </script>
</body>
</html>`;
  }
}
