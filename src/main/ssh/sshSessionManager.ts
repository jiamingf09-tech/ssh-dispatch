import { Client, type ClientChannel } from 'ssh2';
import type {
  HostConnectionStatus,
  NodeTelemetry,
  SshHostConfig
} from '../../shared/types';
import {
  buildSshConnectConfig,
  execOnClient,
  normalizeLinuxArch
} from './osProbe';
import { formatNonLinuxWarning } from '../../shared/i18n';
import { detectPowerBroadcast, detectPowerCommand } from '../../shared/terminalRules';
import { verifySudoOnClient } from './sudoVerifier';
import { ensureRemoteBtopInstalled, startRemoteBtopPty } from './btopProvisioner';
import { sampleNodeTelemetry } from './telemetryPoller';

interface ManagedSession {
  host: SshHostConfig;
  client: Client | null;
  shellStream: ClientChannel | null;
  btopStream: ClientChannel | null;
  shellCols: number;
  shellRows: number;
  btopCols: number;
  btopRows: number;
  status: HostConnectionStatus;
  telemetry?: NodeTelemetry;
  reconnectTimer: NodeJS.Timeout | null;
  telemetryTimer: NodeJS.Timeout | null;
  powerOffCloseTimer: NodeJS.Timeout | null;
  manualDisconnect: boolean;
  pendingPowerAction: { kind: 'poweroff' | 'reboot'; detectedAt: number } | null;
  outputTailBuffer: string;
  inputLineBuffer: string;
  btopBinaryPath?: string;
}

export interface SessionManagerCallbacks {
  getHostConfig: (hostId: string) => SshHostConfig | undefined;
  onStatus?: (status: HostConnectionStatus) => void;
  onTelemetry?: (telemetry: NodeTelemetry) => void;
  onTermData?: (hostId: string, data: string) => void;
  onBtopData?: (hostId: string, data: string) => void;
  onAlert?: (alert: { level: 'info' | 'warn' | 'error'; hostId?: string; messageZh: string; messageEn: string }) => void;
  onHostAutoDisconnected?: (hostId: string, reason: 'powered_off') => void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5;
const DEFAULT_POWEROFF_GRACE_MS = 500;
const POWER_ACTION_TTL_MS = 90_000;

export class SshSessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly callbacks: SessionManagerCallbacks;
  private readonly reconnectBackoffMs: number[];
  private readonly maxReconnectAttempts: number;
  private readonly powerOffGraceMs: number;

  constructor(
    callbacks: SessionManagerCallbacks,
    options?: {
      reconnectBackoffMs?: number[];
      maxReconnectAttempts?: number;
      powerOffGraceMs?: number;
    }
  ) {
    this.callbacks = callbacks;
    this.reconnectBackoffMs = options?.reconnectBackoffMs ?? BACKOFF_MS;
    this.maxReconnectAttempts = options?.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;
    this.powerOffGraceMs = options?.powerOffGraceMs ?? DEFAULT_POWEROFF_GRACE_MS;
  }

  listStatuses(): HostConnectionStatus[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.status }));
  }

  getStatus(hostId: string): HostConnectionStatus | undefined {
    const s = this.sessions.get(hostId);
    return s ? { ...s.status } : undefined;
  }

  getTelemetry(hostId: string): NodeTelemetry | undefined {
    return this.sessions.get(hostId)?.telemetry;
  }

  getAllTelemetry(): NodeTelemetry[] {
    const out: NodeTelemetry[] = [];
    for (const s of this.sessions.values()) {
      if (s.telemetry) out.push(s.telemetry);
    }
    return out;
  }

  isConnected(hostId: string): boolean {
    const s = this.sessions.get(hostId);
    return Boolean(s && s.client && s.status.state === 'connected');
  }

  getConnectedHostIds(): string[] {
    return Array.from(this.sessions.entries())
      .filter(([, s]) => s.status.state === 'connected' && s.client)
      .map(([id]) => id);
  }

  async connectHost(hostId: string): Promise<HostConnectionStatus> {
    const host = this.callbacks.getHostConfig(hostId);
    if (!host) {
      throw new Error(`Host ${hostId} not found in Vault`);
    }

    let session = this.sessions.get(hostId);
    if (!session) {
      session = {
        host,
        client: null,
        shellStream: null,
        btopStream: null,
        shellCols: 100,
        shellRows: 30,
        btopCols: 80,
        btopRows: 30,
        status: {
          hostId,
          state: 'disconnected',
          reconnectAttempt: 0,
          btopState: 'idle'
        },
        reconnectTimer: null,
        telemetryTimer: null,
        powerOffCloseTimer: null,
        manualDisconnect: false,
        pendingPowerAction: null,
        outputTailBuffer: '',
        inputLineBuffer: ''
      };
      this.sessions.set(hostId, session);
    } else {
      session.host = host;
    }

    session.manualDisconnect = false;
    session.pendingPowerAction = null;
    session.outputTailBuffer = '';
    session.inputLineBuffer = '';
    if (session.powerOffCloseTimer) {
      clearTimeout(session.powerOffCloseTimer);
      session.powerOffCloseTimer = null;
    }
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }

    return this.establishConnection(session);
  }

  markPersistedDisconnected(
    hostId: string,
    reason: 'manual' | 'powered_off' = 'manual'
  ): HostConnectionStatus | undefined {
    const host = this.callbacks.getHostConfig(hostId);
    if (!host) return undefined;

    const statusPatch: HostConnectionStatus =
      reason === 'powered_off'
        ? {
            hostId,
            state: 'disconnected',
            reconnectAttempt: 0,
            btopState: 'idle',
            btopMessage: '服务器已关机 / Powered off',
            messageZh: '上次会话中服务器已关机（未自动重连，点击“连接”可重新接入）',
            messageEn:
              'Server was powered off in previous session (auto-reconnect disabled; click Connect to reconnect)'
          }
        : {
            hostId,
            state: 'disconnected',
            reconnectAttempt: 0,
            btopState: 'idle',
            btopMessage: '已手动断开连接',
            messageZh: '已手动断开连接（重启不自动重连，点击“连接”可重新接入）',
            messageEn:
              'Disconnected manually (persisted across restarts; click Connect to reconnect)'
          };

    let session = this.sessions.get(hostId);
    if (!session) {
      session = {
        host,
        client: null,
        shellStream: null,
        btopStream: null,
        shellCols: 100,
        shellRows: 30,
        btopCols: 80,
        btopRows: 30,
        status: statusPatch,
        reconnectTimer: null,
        telemetryTimer: null,
        powerOffCloseTimer: null,
        manualDisconnect: true,
        pendingPowerAction: null,
        outputTailBuffer: '',
        inputLineBuffer: ''
      };
      this.sessions.set(hostId, session);
      this.callbacks.onStatus?.({ ...session.status });
      return { ...session.status };
    }

    session.host = host;
    session.manualDisconnect = true;
    session.pendingPowerAction = null;
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    this.cleanupClientStreams(session);
    session.telemetry = undefined;
    this.updateStatus(session, statusPatch);
    return { ...session.status };
  }

  private async establishConnection(session: ManagedSession): Promise<HostConnectionStatus> {
    const { host } = session;
    this.cleanupClientStreams(session);

    this.updateStatus(session, {
      state: 'connecting',
      messageZh: `正在连接 ${host.name} (${host.host}:${host.port})...`,
      messageEn: `Connecting to ${host.name} (${host.host}:${host.port})...`
    });

    const client = new Client();
    session.client = client;

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        client.once('ready', () => {
          settled = true;
          resolve();
        });
        client.once('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        client.once('close', () => {
          if (!settled) {
            settled = true;
            reject(new Error('SSH connection closed before ready'));
          }
        });
        client.connect(buildSshConnectConfig(host));
      });

      // Bind disconnect / error handlers AFTER ready
      if (session.manualDisconnect || session.client !== client) {
        try {
          client.end();
        } catch {
          // ignore
        }
        return { ...session.status };
      }

      // Enforce Linux-only policy on connect as well
      const osCheck = await execOnClient(client, 'uname -s && uname -m', { timeoutMs: 8000 });
      if (session.manualDisconnect || session.client !== client) {
        try {
          client.end();
        } catch {
          // ignore
        }
        return { ...session.status };
      }

      const [kernelRaw = '', archRaw = ''] = osCheck.stdout.trim().split(/\r?\n/);
      const kernelName = kernelRaw.trim();
      if (kernelName !== 'Linux') {
        const { warningZh, warningEn } = formatNonLinuxWarning(kernelName || 'Unknown');
        session.manualDisconnect = true;
        client.end();
        this.updateStatus(session, {
          state: 'error',
          messageZh: warningZh,
          messageEn: warningEn
        });
        this.callbacks.onAlert?.({
          level: 'error',
          hostId: host.id,
          messageZh: warningZh,
          messageEn: warningEn
        });
        return { ...session.status };
      }

      const detectedArch = normalizeLinuxArch(archRaw);
      const archForBtop = detectedArch === 'aarch64' ? 'aarch64' : 'x86_64';

      client.on('error', (err) => {
        if (session.client !== client) return;
        this.handleUnexpectedDrop(session, err.message);
      });
      client.on('close', () => {
        if (session.client !== client) return;
        if (!session.manualDisconnect) {
          this.handleUnexpectedDrop(session, 'Connection closed / 连接已断开');
        }
      });

      this.updateStatus(session, {
        state: 'connected',
        reconnectAttempt: 0,
        nextRetryMs: undefined,
        lastConnectedAt: Date.now(),
        messageZh: `已连接 ${host.name}`,
        messageEn: `Connected to ${host.name}`
      });

      // Open primary interactive terminal PTY
      await this.openShellPty(session);

      // Start telemetry polling
      this.startTelemetryLoop(session);

      // Provision & launch offline btop on right pane asynchronously so shell is instant
      void this.provisionAndStartBtop(session, archForBtop);

      return { ...session.status };
    } catch (err) {
      if (session.manualDisconnect || session.client !== client) {
        return { ...session.status };
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = msg.toLowerCase().includes('timed out');
      this.updateStatus(session, {
        state: isTimeout ? 'timeout' : 'disconnected',
        btopState: 'idle',
        messageZh: isTimeout ? `连接超时: ${msg}` : `连接失败: ${msg}`,
        messageEn: isTimeout ? `Connection timed out: ${msg}` : `Connection failed: ${msg}`
      });
      if (session.status.reconnectAttempt === 0) {
        this.callbacks.onAlert?.({
          level: 'warn',
          hostId: host.id,
          messageZh: `[${host.name}] ${isTimeout ? 'SSH 连接超时' : 'SSH 连接中断'}: ${msg}`,
          messageEn: `[${host.name}] ${isTimeout ? 'SSH connection timed out' : 'SSH connection dropped'}: ${msg}`
        });
      }
      if (!session.manualDisconnect) {
        this.scheduleReconnect(session);
      }
      return { ...session.status };
    }
  }

  private async openShellPty(session: ManagedSession): Promise<void> {
    const client = session.client;
    if (!client) return;
    await new Promise<void>((resolve, reject) => {
      client.shell(
        {
          term: 'xterm-256color',
          cols: session.shellCols,
          rows: session.shellRows
        },
        (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          session.shellStream = stream;
          stream.on('data', (d: Buffer) => {
            const text = d.toString('utf8');
            this.callbacks.onTermData?.(session.host.id, text);
            this.inspectRemoteOutputForPowerEvent(session, text);
          });
          stream.stderr.on('data', (d: Buffer) => {
            const text = d.toString('utf8');
            this.callbacks.onTermData?.(session.host.id, text);
            this.inspectRemoteOutputForPowerEvent(session, text);
          });
          stream.on('close', () => {
            if (session.shellStream === stream) {
              session.shellStream = null;
            }
          });
          resolve();
        }
      );
    });
  }

  private async provisionAndStartBtop(
    session: ManagedSession,
    arch: 'x86_64' | 'aarch64'
  ): Promise<void> {
    if (!session.client || session.status.state !== 'connected') return;

    this.updateStatus(session, {
      btopState: 'installing',
      btopMessage: '检查并离线部署 btop...'
    });

    try {
      const sudoCheck = await verifySudoOnClient(session.client, session.host.sudoPassword);
      if (!sudoCheck.valid) {
        this.updateStatus(session, {
          btopState: 'error',
          btopMessage: `Sudo 验证失败: ${sudoCheck.error ?? 'invalid password'}`
        });
        return;
      }

      const installed = await ensureRemoteBtopInstalled({
        client: session.client,
        arch,
        sudoPassword: session.host.sudoPassword,
        onStatus: (msg) => {
          this.updateStatus(session, { btopMessage: msg });
        }
      });

      session.btopBinaryPath = installed.binaryPath;
      if (!session.client || session.status.state !== 'connected') return;

      const btopStream = await startRemoteBtopPty({
        client: session.client,
        binaryPath: installed.binaryPath,
        cols: session.btopCols,
        rows: session.btopRows,
        onData: (chunk) => {
          this.callbacks.onBtopData?.(session.host.id, chunk);
          this.inspectRemoteOutputForPowerEvent(session, chunk);
        },
        onClose: () => {
          if (session.btopStream === btopStream) {
            session.btopStream = null;
            if (session.status.state === 'connected' && !session.pendingPowerAction) {
              this.updateStatus(session, { btopState: 'idle', btopMessage: 'btop stopped' });
            }
          }
        }
      });

      session.btopStream = btopStream;
      this.updateStatus(session, {
        btopState: 'running',
        btopMessage: installed.provisionedOffline
          ? '离线部署完成，正在实时监控'
          : '正在实时监控'
      });
    } catch (err) {
      if (
        session.manualDisconnect ||
        session.pendingPowerAction !== null ||
        session.status.state !== 'connected'
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatus(session, {
        btopState: 'error',
        btopMessage: msg
      });
    }
  }

  async restartBtop(hostId: string): Promise<void> {
    const session = this.sessions.get(hostId);
    if (!session?.client || session.status.state !== 'connected') {
      throw new Error('Host is not connected');
    }
    if (session.btopStream) {
      try {
        session.btopStream.close();
      } catch {
        // ignore
      }
      session.btopStream = null;
    }
    await this.provisionAndStartBtop(session, session.host.detectedArch || 'x86_64');
  }

  private startTelemetryLoop(session: ManagedSession): void {
    if (session.telemetryTimer) {
      clearInterval(session.telemetryTimer);
    }
    const poll = async () => {
      if (!session.client || session.status.state !== 'connected') return;
      try {
        const telemetry = await sampleNodeTelemetry(session.host.id, session.client);
        session.telemetry = telemetry;
        this.callbacks.onTelemetry?.(telemetry);
      } catch {
        // transient sample failure ignored
      }
    };
    void poll();
    session.telemetryTimer = setInterval(() => void poll(), 3000);
    session.telemetryTimer.unref?.();
  }

  private inspectRemoteOutputForPowerEvent(session: ManagedSession, chunk: string): void {
    if (session.manualDisconnect || session.status.state !== 'connected') return;
    session.outputTailBuffer = (session.outputTailBuffer + chunk).slice(-600);
    const detected = detectPowerBroadcast(session.outputTailBuffer);
    if (detected === 'poweroff') {
      this.handleDetectedPowerOff(session);
    } else if (detected === 'reboot') {
      this.handleDetectedReboot(session);
    }
  }

  private handleDetectedPowerOff(session: ManagedSession): void {
    if (
      session.manualDisconnect &&
      session.pendingPowerAction?.kind === 'poweroff' &&
      session.status.state === 'disconnected'
    ) {
      return;
    }

    session.manualDisconnect = true;
    session.pendingPowerAction = { kind: 'poweroff', detectedAt: Date.now() };
    session.outputTailBuffer = '';

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    if (session.telemetryTimer) {
      clearInterval(session.telemetryTimer);
      session.telemetryTimer = null;
    }
    if (session.btopStream) {
      try {
        session.btopStream.close();
      } catch {
        // ignore
      }
      session.btopStream = null;
    }
    session.telemetry = undefined;

    this.updateStatus(session, {
      state: 'disconnected',
      reconnectAttempt: 0,
      nextRetryMs: undefined,
      btopState: 'idle',
      btopMessage: '服务器已关机 / Powered off',
      messageZh: '检测到服务器已关机，已自动断开连接（停止自动重连）',
      messageEn: 'Server power-off detected; disconnected automatically (auto-reconnect stopped)'
    });

    this.callbacks.onAlert?.({
      level: 'info',
      hostId: session.host.id,
      messageZh: `[${session.host.name}] 检测到服务器正在关机，已自动断开连接并停止自动重连`,
      messageEn: `[${session.host.name}] Server power-off detected; disconnected and stopped auto-reconnect`
    });
    this.callbacks.onHostAutoDisconnected?.(session.host.id, 'powered_off');

    if (!session.powerOffCloseTimer) {
      session.powerOffCloseTimer = setTimeout(() => {
        session.powerOffCloseTimer = null;
        this.cleanupClientStreams(session);
      }, this.powerOffGraceMs);
      session.powerOffCloseTimer.unref?.();
    }
  }

  private handleDetectedReboot(session: ManagedSession): void {
    if (session.manualDisconnect) return;
    const alreadyRebooting =
      session.pendingPowerAction?.kind === 'reboot' && session.status.state === 'reconnecting';
    session.pendingPowerAction = { kind: 'reboot', detectedAt: Date.now() };
    session.outputTailBuffer = '';

    if (session.telemetryTimer) {
      clearInterval(session.telemetryTimer);
      session.telemetryTimer = null;
    }
    if (session.btopStream) {
      try {
        session.btopStream.close();
      } catch {
        // ignore
      }
      session.btopStream = null;
    }
    session.telemetry = undefined;

    if (!alreadyRebooting) {
      this.updateStatus(session, {
        btopState: 'idle',
        btopMessage: '服务器正在重启 / Rebooting...',
        messageZh: '检测到服务器正在重启，等待上线后自动重连...',
        messageEn: 'Server reboot detected; waiting for host to come back online...'
      });
      this.callbacks.onAlert?.({
        level: 'info',
        hostId: session.host.id,
        messageZh: `[${session.host.name}] 检测到服务器正在重启，将在断开后尝试自动重连`,
        messageEn: `[${session.host.name}] Server reboot detected; will auto-reconnect once back online`
      });
    }
  }

  private handleUnexpectedDrop(session: ManagedSession, reason: string): void {
    if (session.manualDisconnect) return;
    if (session.status.state === 'reconnecting') return;

    const pending = session.pendingPowerAction;
    if (pending && Date.now() - pending.detectedAt < POWER_ACTION_TTL_MS) {
      if (pending.kind === 'poweroff') {
        this.handleDetectedPowerOff(session);
        return;
      }
      if (pending.kind === 'reboot') {
        this.cleanupClientStreams(session);
        session.telemetry = undefined;
        this.updateStatus(session, {
          btopState: 'idle',
          btopMessage: '服务器正在重启 / Rebooting...'
        });
        this.scheduleReconnect(session);
        return;
      }
    }

    this.cleanupClientStreams(session);
    session.telemetry = undefined;
    const isTimeout = reason.toLowerCase().includes('timeout') || reason.toLowerCase().includes('keepalive');
    this.updateStatus(session, {
      state: isTimeout ? 'timeout' : 'disconnected',
      btopState: 'idle',
      messageZh: `${isTimeout ? 'SSH 心跳超时断开' : 'SSH 连接意外断开'}: ${reason}`,
      messageEn: `${isTimeout ? 'SSH keepalive timeout' : 'SSH connection dropped'}: ${reason}`
    });
    this.callbacks.onAlert?.({
      level: 'warn',
      hostId: session.host.id,
      messageZh: `[${session.host.name}] 连接断开，正在自动重连... (${reason})`,
      messageEn: `[${session.host.name}] Disconnected, auto-reconnecting... (${reason})`
    });
    this.scheduleReconnect(session);
  }

  private scheduleReconnect(session: ManagedSession): void {
    if (session.manualDisconnect || session.reconnectTimer) return;
    const maxAttempts =
      session.pendingPowerAction?.kind === 'reboot'
        ? Math.max(12, this.maxReconnectAttempts)
        : this.maxReconnectAttempts;

    if (session.status.reconnectAttempt >= maxAttempts) {
      session.pendingPowerAction = null;
      this.updateStatus(session, {
        state: 'disconnected',
        nextRetryMs: undefined,
        btopState: 'idle',
        btopMessage: '服务器已离线 / Offline',
        messageZh: '自动重连次数已达上限，服务器可能已关机或离线（可随时点击“连接”重试）',
        messageEn: 'Auto-reconnect limit reached; server may be powered off or offline (click Connect to retry)'
      });
      this.callbacks.onAlert?.({
        level: 'warn',
        hostId: session.host.id,
        messageZh: `[${session.host.name}] 已停止自动重连，服务器可能已关机或离线`,
        messageEn: `[${session.host.name}] Stopped auto-reconnect; server may be powered off or offline`
      });
      return;
    }

    const attempt = session.status.reconnectAttempt + 1;
    const delay =
      this.reconnectBackoffMs[Math.min(attempt - 1, this.reconnectBackoffMs.length - 1)] ?? 15000;

    this.updateStatus(session, {
      state: 'reconnecting',
      reconnectAttempt: attempt,
      nextRetryMs: delay,
      btopState: 'idle',
      messageZh:
        session.pendingPowerAction?.kind === 'reboot'
          ? `服务器重启中，将在 ${(delay / 1000).toFixed(1)}s 后进行第 ${attempt}/${maxAttempts} 次重连...`
          : `将在 ${(delay / 1000).toFixed(1)}s 后进行第 ${attempt}/${maxAttempts} 次重连...`,
      messageEn:
        session.pendingPowerAction?.kind === 'reboot'
          ? `Rebooting, reconnecting (attempt #${attempt}/${maxAttempts}) in ${(delay / 1000).toFixed(1)}s...`
          : `Reconnecting (attempt #${attempt}/${maxAttempts}) in ${(delay / 1000).toFixed(1)}s...`
    });

    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      if (!session.manualDisconnect) {
        void this.establishConnection(session);
      }
    }, delay);
    session.reconnectTimer.unref?.();
  }

  disconnectHost(hostId: string): void {
    let session = this.sessions.get(hostId);
    if (!session) {
      const host = this.callbacks.getHostConfig(hostId);
      if (!host) return;
      session = {
        host,
        client: null,
        shellStream: null,
        btopStream: null,
        shellCols: 100,
        shellRows: 30,
        btopCols: 80,
        btopRows: 30,
        status: {
          hostId,
          state: 'disconnected',
          reconnectAttempt: 0,
          btopState: 'idle',
          btopMessage: '已手动断开连接',
          messageZh: '已手动断开连接',
          messageEn: 'Disconnected manually'
        },
        reconnectTimer: null,
        telemetryTimer: null,
        powerOffCloseTimer: null,
        manualDisconnect: true,
        pendingPowerAction: null,
        outputTailBuffer: '',
        inputLineBuffer: ''
      };
      this.sessions.set(hostId, session);
      this.callbacks.onStatus?.({ ...session.status });
      return;
    }
    session.manualDisconnect = true;
    session.pendingPowerAction = null;
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    this.cleanupClientStreams(session);
    session.telemetry = undefined;
    this.updateStatus(session, {
      state: 'disconnected',
      reconnectAttempt: 0,
      nextRetryMs: undefined,
      btopState: 'idle',
      btopMessage: '已手动断开连接',
      messageZh: '已手动断开连接',
      messageEn: 'Disconnected manually'
    });
  }

  disconnectAll(): void {
    for (const hostId of this.sessions.keys()) {
      this.disconnectHost(hostId);
    }
  }

  writeTerminal(hostId: string, data: string): void {
    const session = this.sessions.get(hostId);
    if (!session) return;

    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const line = session.inputLineBuffer.trim();
        session.inputLineBuffer = '';
        if (line) {
          const power = detectPowerCommand(line);
          if (power === 'poweroff' || power === 'reboot') {
            session.pendingPowerAction = { kind: power, detectedAt: Date.now() };
          } else if (power === 'cancel_shutdown') {
            session.pendingPowerAction = null;
          }
        }
      } else if (ch === '\x03' || ch === '\x15') {
        session.inputLineBuffer = '';
        if (ch === '\x03' && session.status.state === 'connected') {
          session.pendingPowerAction = null;
        }
      } else if (ch === '\x7f' || ch === '\b') {
        session.inputLineBuffer = session.inputLineBuffer.slice(0, -1);
      } else if (ch >= ' ' && ch !== '\x7f' && session.inputLineBuffer.length < 256) {
        session.inputLineBuffer += ch;
      }
    }

    if (session.shellStream) {
      session.shellStream.write(data);
    }
  }

  resizeTerminal(hostId: string, cols: number, rows: number): void {
    const session = this.sessions.get(hostId);
    if (!session) return;
    session.shellCols = Math.max(20, cols);
    session.shellRows = Math.max(5, rows);
    session.shellStream?.setWindow(session.shellRows, session.shellCols, 0, 0);
  }

  resizeBtop(hostId: string, cols: number, rows: number): void {
    const session = this.sessions.get(hostId);
    if (!session) return;
    session.btopCols = Math.max(40, cols);
    session.btopRows = Math.max(12, rows);
    session.btopStream?.setWindow(session.btopRows, session.btopCols, 0, 0);
  }

  async execCommand(
    hostId: string,
    command: string,
    options?: {
      cwd?: string;
      timeoutMs?: number;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
      signal?: AbortSignal;
    }
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    const session = this.sessions.get(hostId);
    if (!session?.client || session.status.state !== 'connected') {
      throw new Error(`Host ${hostId} is not connected`);
    }
    if (options?.signal?.aborted) {
      return { stdout: '', stderr: '', exitCode: 130 };
    }
    const wrappedCmd = options?.cwd
      ? `cd ${JSON.stringify(options.cwd)} && ${command}`
      : command;

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      if (options?.timeoutMs) {
        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error(`Command timed out after ${options.timeoutMs}ms`));
          }
        }, options.timeoutMs);
      }

      session.client!.exec(wrappedCmd, (err, stream) => {
        if (err) {
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }

        const onAbort = () => {
          try {
            stream.signal('TERM');
            stream.signal('KILL');
            stream.close();
          } catch {
            // ignore
          }
          if (!settled) {
            settled = true;
            if (timer) clearTimeout(timer);
            resolve({ stdout, stderr, exitCode: 130 });
          }
        };
        options?.signal?.addEventListener('abort', onAbort, { once: true });

        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stdout += text;
          options?.onStdout?.(text);
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderr += text;
          options?.onStderr?.(text);
        });
        stream.on('close', (code: number | null) => {
          options?.signal?.removeEventListener('abort', onAbort);
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve({ stdout, stderr, exitCode: code ?? 0 });
          }
        });
      });
    });
  }

  getRawClient(hostId: string): Client | null {
    return this.sessions.get(hostId)?.client ?? null;
  }

  async readRemoteFileHead(hostId: string, filePath: string, maxLines = 120): Promise<string> {
    const safePath = JSON.stringify(filePath);
    const res = await this.execCommand(
      hostId,
      `head -n ${Math.max(10, Math.min(300, maxLines))} ${safePath} 2>/dev/null || true`,
      { timeoutMs: 5000 }
    );
    return res.stdout;
  }

  private cleanupClientStreams(session: ManagedSession): void {
    if (session.powerOffCloseTimer) {
      clearTimeout(session.powerOffCloseTimer);
      session.powerOffCloseTimer = null;
    }
    if (session.telemetryTimer) {
      clearInterval(session.telemetryTimer);
      session.telemetryTimer = null;
    }
    try {
      session.shellStream?.close();
    } catch {
      // ignore
    }
    try {
      session.btopStream?.close();
    } catch {
      // ignore
    }
    try {
      session.client?.end();
    } catch {
      // ignore
    }
    session.shellStream = null;
    session.btopStream = null;
    session.client = null;
  }

  private updateStatus(session: ManagedSession, patch: Partial<HostConnectionStatus>): void {
    session.status = { ...session.status, ...patch };
    this.callbacks.onStatus?.({ ...session.status });
  }
}
