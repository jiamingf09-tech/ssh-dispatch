import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app, ipcMain, shell, type BrowserWindow } from 'electron';
import { utils as ssh2Utils } from 'ssh2';
import { IPC } from '../shared/ipcChannels';
import type {
  LlmProviderConfig,
  LlmProviderType,
  LockPolicy,
  SshAuthorizedKeyEntry,
  SshHostConfig,
  SystemSshHostCandidate
} from '../shared/types';
import { VaultService } from './security/vaultService';
import { PasskeyLoopbackServer } from './security/passkeyLoopback';
import { SshSessionManager } from './ssh/sshSessionManager';
import { probeTargetOs, type SshTargetConnectionInput } from './ssh/osProbe';
import { verifySudoCredentials } from './ssh/sudoVerifier';
import { checkSystemSshHosts } from './ssh/systemSshConfig';
import { probeProviderModels, DEEPSEEK_PUBLIC_BASE_URL } from './agent/providerRegistry';
import { SlurmScheduler } from './scheduler/slurmScheduler';
import { HttpApiServer } from './interfaces/httpApiServer';
import { SshProxyServer } from './interfaces/sshProxyServer';

export interface AppServices {
  vault: VaultService;
  passkeyServer: PasskeyLoopbackServer;
  sessionManager: SshSessionManager;
  scheduler: SlurmScheduler;
  httpServer: HttpApiServer;
  sshProxyServer: SshProxyServer;
  shutdown: () => Promise<void>;
}

const execFileAsync = promisify(execFile);

function computeSshKeyFingerprint(pubKeyLine: string): string {
  const parsed = ssh2Utils.parseKey(pubKeyLine);
  if (!parsed || parsed instanceof Error || Array.isArray(parsed)) {
    throw new Error('Invalid SSH public key format');
  }
  const hash = crypto.createHash('sha256').update(parsed.getPublicSSH()).digest('base64');
  return `SHA256:${hash.replace(/=+$/, '')}`;
}

export async function initializeAppServices(params: {
  dataDir: string;
  getMainWindow: () => BrowserWindow | null;
}): Promise<AppServices> {
  const sendToRenderer = (channel: string, payload: unknown) => {
    const win = params.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  function focusMainWindow(): void {
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
    const win = params.getMainWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  let httpServer!: HttpApiServer;
  let sshProxyServer!: SshProxyServer;
  let sessionManager!: SshSessionManager;

  const vault = new VaultService({
    dataDir: params.dataDir
  });
  await vault.loadMetadata();

  const passkeyServer = new PasskeyLoopbackServer({
    listCredentials: () =>
      vault.listPasskeyCredentials().map((p) => ({
        id: p.id,
        label: p.label,
        credentialId: p.credentialId,
        publicKeyBase64Url: p.publicKeyBase64Url,
        counter: p.counter,
        transports: p.transports
      })),
    onRegistered: async (record) => {
      await vault.registerPasskeySlotAdmin(record);
      sendToRenderer(IPC.EVT_VAULT_STATUS, vault.getStatus());
      sendToRenderer(IPC.EVT_PASSKEY_CEREMONY_DONE, { mode: 'register' });
      focusMainWindow();
    },
    onAuthenticated: async (credentialId, newCounter, mode) => {
      if (mode === 'unlock') {
        await vault.unlockWithVerifiedPasskey(credentialId, newCounter);
        await onVaultUnlocked();
      } else {
        const { adminToken, status } = vault.grantAdminToken();
        sendToRenderer(IPC.EVT_VAULT_STATUS, status);
        sendToRenderer(IPC.EVT_ADMIN_TOKEN, adminToken);
      }
      sendToRenderer(IPC.EVT_PASSKEY_CEREMONY_DONE, { mode: 'authenticate', purpose: mode });
      focusMainWindow();
    }
  });
  await passkeyServer.start(17881);

  sessionManager = new SshSessionManager({
    getHostConfig: (hostId) => vault.getHostConfig(hostId),
    onStatus: (status) => sendToRenderer(IPC.EVT_HOST_STATUS, status),
    onTelemetry: (telemetry) => sendToRenderer(IPC.EVT_TELEMETRY, telemetry),
    onTermData: (hostId, data) => sendToRenderer(IPC.EVT_TERM_DATA, { hostId, data }),
    onBtopData: (hostId, data) => sendToRenderer(IPC.EVT_BTOP_DATA, { hostId, data }),
    onAlert: (alert) => sendToRenderer(IPC.EVT_ALERT, alert),
    onHostAutoDisconnected: (hostId, reason) => {
      if (vault.isUnlocked()) {
        void vault.setHostAutoConnect(hostId, false, reason);
      }
    }
  });

  const scheduler = new SlurmScheduler({
    listHosts: () => vault.listPublicHosts(),
    getConnectedHostIds: () => sessionManager.getConnectedHostIds(),
    getTelemetry: (hostId) => sessionManager.getTelemetry(hostId),
    getAllTelemetry: () => sessionManager.getAllTelemetry(),
    getActiveLlmConfig: () => {
      if (!vault.isUnlocked()) return undefined;
      const activeType = vault.getActiveLlmProvider();
      return vault.getLlmProviderConfig(activeType);
    },
    execCommand: (hostId, command, options) => sessionManager.execCommand(hostId, command, options),
    readRemoteFileHead: (hostId, filePath, maxLines) =>
      sessionManager.readRemoteFileHead(hostId, filePath, maxLines),
    writeTerminalNotice: (hostId, text) => {
      sendToRenderer(IPC.EVT_TERM_DATA, { hostId, data: text });
    },
    onJobUpdate: (job) => {
      sendToRenderer(IPC.EVT_JOB_UPDATE, job);
      httpServer?.notifyJobUpdate(job);
    },
    onJobDeleted: (jobId) => {
      sendToRenderer(IPC.EVT_JOB_DELETED, jobId);
    }
  });

  httpServer = new HttpApiServer({
    isVaultUnlocked: () => vault.isUnlocked(),
    getAgentToken: () => vault.getAgentApiToken(),
    listHosts: () => vault.listPublicHosts(),
    getTelemetry: (hostId) => sessionManager.getTelemetry(hostId),
    getConnectedHostIds: () => sessionManager.getConnectedHostIds(),
    scheduler
  });
  await httpServer.start(17880);

  sshProxyServer = new SshProxyServer({
    isVaultUnlocked: () => vault.isUnlocked(),
    getAgentToken: () => vault.getAgentApiToken(),
    getHostKeyPem: () => vault.getSshProxyConfig().hostKeyPem,
    getAuthorizedKeys: () => vault.getSshProxyConfig().authorizedKeys,
    scheduler
  });

  async function onVaultUnlocked(): Promise<void> {
    await httpServer.syncDiscoveryFile();
    const proxyCfg = vault.getSshProxyConfig();
    if (proxyCfg.enabled) {
      await sshProxyServer.start(proxyCfg.port).catch((err) => {
        sendToRenderer(IPC.EVT_ALERT, {
          level: 'warn',
          messageZh: `本地 SSH 代理端口 :${proxyCfg.port} 启动失败: ${err.message}`,
          messageEn: `Local SSH proxy :${proxyCfg.port} failed to start: ${err.message}`
        });
      });
    }
    // Auto-connect saved Linux hosts unless persisted as manually disconnected or powered off
    for (const host of vault.listPublicHosts()) {
      if (host.autoConnect === false) {
        sessionManager.markPersistedDisconnected(host.id, host.disconnectedReason ?? 'manual');
      } else {
        void sessionManager.connectHost(host.id);
      }
    }
    sendToRenderer(IPC.EVT_VAULT_STATUS, vault.getStatus());
  }

  async function onVaultLocked(): Promise<void> {
    sessionManager.disconnectAll();
    await sshProxyServer.stop();
    await httpServer.syncDiscoveryFile();
  }

  vault.setOnLockChanged((status) => {
    if (!status.unlocked) {
      void onVaultLocked();
    }
    sendToRenderer(IPC.EVT_VAULT_STATUS, status);
  });

  // --- Register IPC Handlers ---

  ipcMain.handle(IPC.VAULT_STATUS, () => vault.getStatus());

  ipcMain.handle(
    IPC.VAULT_INIT,
    async (_e, payload: { masterPassword: string; lockPolicy?: LockPolicy }) => {
      const res = await vault.initialize(payload.masterPassword, payload.lockPolicy);
      await onVaultUnlocked();
      return res;
    }
  );

  ipcMain.handle(IPC.VAULT_UNLOCK_PASSWORD, async (_e, password: string) => {
    const status = await vault.unlockWithPassword(password);
    await onVaultUnlocked();
    return status;
  });

  ipcMain.handle(IPC.VAULT_UNLOCK_RECOVERY, async (_e, recoveryKey: string) => {
    const status = await vault.unlockWithRecoveryKey(recoveryKey);
    await onVaultUnlocked();
    return status;
  });

  ipcMain.handle(IPC.VAULT_UNLOCK_TOTP, async (_e, code: string) => {
    const status = await vault.unlockWithTotp(code);
    await onVaultUnlocked();
    return status;
  });

  ipcMain.handle(IPC.VAULT_START_PASSKEY_UNLOCK, async (_e, purpose: 'unlock' | 'admin' = 'unlock') => {
    const ticket = passkeyServer.createCeremonyTicket({
      mode: 'authenticate',
      authPurpose: purpose
    });
    await shell.openExternal(ticket.url);
    return { url: ticket.url, ticketId: ticket.ticketId };
  });

  ipcMain.handle(IPC.VAULT_LOCK, async () => {
    const status = vault.lock();
    await onVaultLocked();
    return status;
  });

  ipcMain.handle(IPC.VAULT_TOUCH_ACTIVITY, () => {
    vault.touchActivity();
  });

  ipcMain.handle(IPC.VAULT_SET_LOCK_POLICY, async (_e, policy: LockPolicy) => {
    return vault.setLockPolicy(policy);
  });

  // Vault Admin Gate
  ipcMain.handle(
    IPC.VAULT_OPEN_ADMIN,
    async (_e, input: { method: 'password' | 'totp' | 'recovery'; secret: string }) => {
      return vault.openAdminSession(input);
    }
  );

  ipcMain.handle(IPC.VAULT_CLOSE_ADMIN, () => vault.closeAdminSession());

  ipcMain.handle(
    IPC.VAULT_GET_HOST_SUDO,
    (_e, payload: { hostId: string; adminToken: string }) => {
      return vault.getHostSudoPasswordAdmin(payload.hostId, payload.adminToken);
    }
  );

  ipcMain.handle(
    IPC.VAULT_UPDATE_HOST_SUDO,
    async (_e, payload: { hostId: string; sudoPassword: string; adminToken: string }) => {
      return vault.updateHostSudoPasswordAdmin(
        payload.hostId,
        payload.sudoPassword,
        payload.adminToken
      );
    }
  );

  ipcMain.handle(
    IPC.VAULT_RESET_PASSWORD,
    async (_e, payload: { newPassword: string; adminToken: string }) => {
      return vault.resetMasterPasswordAdmin(payload.newPassword, payload.adminToken);
    }
  );

  ipcMain.handle(IPC.VAULT_LIST_PASSKEYS, (_e, adminToken: string) => {
    vault.requireAdmin(adminToken);
    return vault.getStatus().passkeys;
  });

  ipcMain.handle(
    IPC.VAULT_ADD_PASSKEY,
    async (_e, payload: { label: string; adminToken: string }) => {
      vault.requireAdmin(payload.adminToken);
      const ticket = passkeyServer.createCeremonyTicket({
        mode: 'register',
        label: payload.label || '1Password Passkey'
      });
      await shell.openExternal(ticket.url);
      return { url: ticket.url, ticketId: ticket.ticketId };
    }
  );

  ipcMain.handle(
    IPC.VAULT_REPLACE_PASSKEY,
    async (_e, payload: { passkeyId: string; label: string; adminToken: string }) => {
      vault.requireAdmin(payload.adminToken);
      const ticket = passkeyServer.createCeremonyTicket({
        mode: 'register',
        label: payload.label || '1Password Passkey',
        replacePasskeyId: payload.passkeyId
      });
      await shell.openExternal(ticket.url);
      return { url: ticket.url, ticketId: ticket.ticketId };
    }
  );

  ipcMain.handle(
    IPC.VAULT_REMOVE_PASSKEY,
    async (_e, payload: { passkeyId: string; adminToken: string }) => {
      return vault.removePasskeyAdmin(payload.passkeyId, payload.adminToken);
    }
  );

  ipcMain.handle(IPC.VAULT_SETUP_TOTP, async (_e, adminToken: string) => {
    return vault.setupTotpAdmin(adminToken);
  });

  ipcMain.handle(
    IPC.VAULT_ENABLE_TOTP,
    async (_e, payload: { code: string; adminToken: string }) => {
      return vault.enableTotpAdmin(payload.code, payload.adminToken);
    }
  );

  ipcMain.handle(IPC.VAULT_DISABLE_TOTP, async (_e, adminToken: string) => {
    return vault.disableTotpAdmin(adminToken);
  });

  ipcMain.handle(IPC.VAULT_OPEN_TOTP_1PASSWORD, async (_e, otpauthUri: string) => {
    if (!otpauthUri || !otpauthUri.startsWith('otpauth://')) {
      throw new Error('Invalid otpauth:// URI');
    }
    if (process.platform === 'darwin') {
      try {
        await execFileAsync('open', ['-b', 'com.1password.1password', otpauthUri]);
        return;
      } catch {
        try {
          await execFileAsync('open', ['-a', '1Password', otpauthUri]);
          return;
        } catch {
          throw new Error(
            '未检测到 1Password 客户端，请确认已安装 1Password for Mac 或手动复制密钥 / 1Password for Mac not found; please copy the secret manually.'
          );
        }
      }
    }
    await shell.openExternal(otpauthUri);
  });

  ipcMain.handle(IPC.VAULT_REGENERATE_RECOVERY, async (_e, adminToken: string) => {
    return vault.regenerateRecoveryKeyAdmin(adminToken);
  });

  ipcMain.handle(IPC.VAULT_GET_AGENT_TOKEN, (_e, adminToken: string) => {
    vault.requireAdmin(adminToken);
    return vault.getAgentApiToken();
  });

  ipcMain.handle(IPC.VAULT_ROTATE_AGENT_TOKEN, async (_e, adminToken: string) => {
    const token = await vault.rotateAgentApiTokenAdmin(adminToken);
    await httpServer.syncDiscoveryFile();
    return token;
  });

  // Hosts & SSH
  ipcMain.handle(IPC.HOSTS_LIST, () => vault.listPublicHosts());
  ipcMain.handle(IPC.HOSTS_STATUS_LIST, () => sessionManager.listStatuses());

  ipcMain.handle(IPC.HOSTS_PROBE, async (_e, input: SshTargetConnectionInput) => {
    return probeTargetOs(input);
  });

  ipcMain.handle(
    IPC.HOSTS_VERIFY_SUDO,
    async (_e, payload: { ssh: SshTargetConnectionInput; sudoPassword: string }) => {
      return verifySudoCredentials(payload.ssh, payload.sudoPassword);
    }
  );

  ipcMain.handle(
    IPC.HOSTS_ADD,
    async (
      _e,
      payload: {
        name: string;
        host: string;
        port: number;
        username: string;
        authMethod: 'password' | 'privateKey';
        password?: string;
        privateKey?: string;
        passphrase?: string;
        sudoPassword: string;
      }
    ) => {
      const probe = await probeTargetOs({
        host: payload.host,
        port: payload.port,
        username: payload.username,
        authMethod: payload.authMethod,
        password: payload.password,
        privateKey: payload.privateKey,
        passphrase: payload.passphrase
      });

      if (!probe.allowed) {
        return { mounted: false, probe };
      }

      const sudoCheck = await verifySudoCredentials(
        {
          host: payload.host,
          port: payload.port,
          username: payload.username,
          authMethod: payload.authMethod,
          password: payload.password,
          privateKey: payload.privateKey,
          passphrase: payload.passphrase
        },
        payload.sudoPassword
      );

      if (!sudoCheck.valid) {
        return {
          mounted: false,
          probe,
          sudoError: sudoCheck.error || 'Sudo password verification failed'
        };
      }

      const hostConfig: SshHostConfig = {
        id: crypto.randomUUID(),
        name: payload.name.trim() || `${payload.username}@${payload.host}`,
        host: payload.host.trim(),
        port: payload.port || 22,
        username: payload.username.trim(),
        authMethod: payload.authMethod,
        password: payload.password,
        privateKey: payload.privateKey,
        passphrase: payload.passphrase,
        sudoPassword: payload.sudoPassword,
        detectedOs: probe.detectedOs,
        detectedArch: probe.detectedArch === 'aarch64' ? 'aarch64' : 'x86_64',
        osPrettyName: probe.osPrettyName,
        cpuCores: probe.cpuCores,
        totalRamMB: probe.totalRamMB,
        gpuNames: probe.gpuNames,
        smartIntercept: true,
        createdAt: new Date().toISOString()
      };

      const saved = await vault.addOrUpdateHost(hostConfig);
      void sessionManager.connectHost(saved.id);
      return { mounted: true, host: saved, probe };
    }
  );

  ipcMain.handle(IPC.HOSTS_REMOVE, async (_e, hostId: string) => {
    sessionManager.disconnectHost(hostId);
    await vault.removeHost(hostId);
    return vault.listPublicHosts();
  });

  ipcMain.handle(IPC.HOSTS_CONNECT, async (_e, hostId: string) => {
    await vault.setHostAutoConnect(hostId, true, undefined);
    return sessionManager.connectHost(hostId);
  });

  ipcMain.handle(IPC.HOSTS_DISCONNECT, async (_e, hostId: string) => {
    sessionManager.disconnectHost(hostId);
    await vault.setHostAutoConnect(hostId, false, 'manual');
    return sessionManager.getStatus(hostId);
  });

  ipcMain.handle(IPC.HOSTS_RECONNECT, async (_e, hostId: string) => {
    await vault.setHostAutoConnect(hostId, true, undefined);
    sessionManager.disconnectHost(hostId);
    return sessionManager.connectHost(hostId);
  });

  ipcMain.handle(
    IPC.HOSTS_SET_SMART_INTERCEPT,
    async (_e, payload: { hostId: string; enabled: boolean }) => {
      const host = vault.getHostConfig(payload.hostId);
      if (!host) throw new Error('Host not found');
      host.smartIntercept = payload.enabled;
      return vault.addOrUpdateHost(host);
    }
  );

  ipcMain.handle(IPC.HOSTS_CHECK_SYSTEM_SSH, async () => {
    if (!vault.isUnlocked()) {
      return { candidates: [], shouldAutoPrompt: false, promptReason: 'none' as const };
    }
    return checkSystemSshHosts({
      mountedHosts: vault.listPublicHosts(),
      promptState: vault.getSystemSshPromptState()
    });
  });

  ipcMain.handle(IPC.HOSTS_ACK_SYSTEM_SSH, async (_e, configKeys: string[]) => {
    await vault.acknowledgeSystemSshHosts(configKeys);
  });

  ipcMain.handle(
    IPC.HOSTS_IMPORT_SYSTEM_SSH,
    async (
      _e,
      payload: {
        candidate: SystemSshHostCandidate;
        authMethod: 'identityFile' | 'password';
        password?: string;
        passphrase?: string;
        sudoPassword: string;
      }
    ) => {
      const { candidate } = payload;
      let privateKey: string | undefined;
      let sshAuthMethod: 'password' | 'privateKey' = 'password';

      if (payload.authMethod === 'identityFile' && candidate.identityFile) {
        privateKey = await fs.readFile(candidate.identityFile, 'utf8');
        sshAuthMethod = 'privateKey';
      }

      const sshInput: SshTargetConnectionInput = {
        host: candidate.host,
        port: candidate.port,
        username: candidate.username,
        authMethod: sshAuthMethod,
        password: sshAuthMethod === 'password' ? payload.password : undefined,
        privateKey,
        passphrase: sshAuthMethod === 'privateKey' && payload.passphrase ? payload.passphrase : undefined
      };

      const probe = await probeTargetOs(sshInput);
      if (!probe.allowed) {
        await vault.acknowledgeSystemSshHosts([candidate.configKey]);
        return { mounted: false, probe };
      }

      const sudoCheck = await verifySudoCredentials(sshInput, payload.sudoPassword);
      if (!sudoCheck.valid) {
        return {
          mounted: false,
          probe,
          sudoError: sudoCheck.error || 'Sudo password verification failed'
        };
      }

      const hostConfig: SshHostConfig = {
        id: crypto.randomUUID(),
        name: candidate.alias,
        host: candidate.host,
        port: candidate.port || 22,
        username: candidate.username,
        authMethod: sshAuthMethod,
        password: sshInput.password,
        privateKey: sshInput.privateKey,
        passphrase: sshInput.passphrase,
        sudoPassword: payload.sudoPassword,
        detectedOs: probe.detectedOs,
        detectedArch: probe.detectedArch === 'aarch64' ? 'aarch64' : 'x86_64',
        osPrettyName: probe.osPrettyName,
        cpuCores: probe.cpuCores,
        totalRamMB: probe.totalRamMB,
        gpuNames: probe.gpuNames,
        smartIntercept: true,
        createdAt: new Date().toISOString()
      };

      const saved = await vault.addOrUpdateHost(hostConfig);
      await vault.acknowledgeSystemSshHosts([candidate.configKey]);
      void sessionManager.connectHost(saved.id);
      return { mounted: true, host: saved, probe };
    }
  );

  // Terminal & btop
  ipcMain.on(IPC.TERM_WRITE, (_e, payload: { hostId: string; data: string }) => {
    vault.touchActivity();
    sessionManager.writeTerminal(payload.hostId, payload.data);
  });

  ipcMain.on(IPC.TERM_RESIZE, (_e, payload: { hostId: string; cols: number; rows: number }) => {
    sessionManager.resizeTerminal(payload.hostId, payload.cols, payload.rows);
  });

  ipcMain.on(IPC.BTOP_RESIZE, (_e, payload: { hostId: string; cols: number; rows: number }) => {
    sessionManager.resizeBtop(payload.hostId, payload.cols, payload.rows);
  });

  ipcMain.handle(IPC.BTOP_RESTART, async (_e, hostId: string) => {
    await sessionManager.restartBtop(hostId);
  });

  ipcMain.handle(
    IPC.TERM_SUBMIT_COMMAND,
    async (_e, payload: { hostId: string; command: string; cwd?: string }) => {
      vault.touchActivity();
      return scheduler.submitCommand({
        requestedNode: payload.hostId,
        command: payload.command,
        cwd: payload.cwd,
        source: 'terminal',
        wait: false
      });
    }
  );

  // AI Providers
  ipcMain.handle(IPC.LLM_LIST_PROVIDERS, () => vault.listPublicLlmProviders());
  ipcMain.handle(IPC.LLM_GET_ACTIVE_PROVIDER, () => vault.getActiveLlmProvider());
  ipcMain.handle(IPC.LLM_SET_ACTIVE_PROVIDER, async (_e, type: LlmProviderType) => {
    return vault.setActiveLlmProvider(type);
  });

  ipcMain.handle(
    IPC.LLM_SAVE_PROVIDER,
    async (
      _e,
      payload: {
        type: LlmProviderType;
        enabled: boolean;
        apiKey?: string;
        baseUrl?: string;
        selectedModel?: string;
      }
    ) => {
      const existing = vault.getLlmProviderConfig(payload.type);
      const updated: LlmProviderConfig = {
        ...existing,
        enabled: payload.enabled,
        apiKey: payload.apiKey !== undefined ? payload.apiKey : existing.apiKey,
        baseUrl:
          payload.type === 'deepseek'
            ? DEEPSEEK_PUBLIC_BASE_URL
            : payload.baseUrl !== undefined
              ? payload.baseUrl
              : existing.baseUrl,
        selectedModel: payload.selectedModel ?? existing.selectedModel
      };
      return vault.saveLlmProviderConfig(updated);
    }
  );

  ipcMain.handle(
    IPC.LLM_PROBE_MODELS,
    async (
      _e,
      payload: {
        type: LlmProviderType;
        apiKey?: string;
        baseUrl?: string;
      }
    ) => {
      const existing = vault.getLlmProviderConfig(payload.type);
      const effectiveKey = payload.apiKey !== undefined && payload.apiKey !== '' ? payload.apiKey : existing.apiKey;
      const effectiveBaseUrl =
        payload.type === 'deepseek'
          ? DEEPSEEK_PUBLIC_BASE_URL
          : payload.baseUrl ?? existing.baseUrl;

      const models = await probeProviderModels({
        type: payload.type,
        apiKey: effectiveKey,
        baseUrl: effectiveBaseUrl
      });

      const updated: LlmProviderConfig = {
        ...existing,
        enabled: true,
        apiKey: effectiveKey,
        baseUrl: effectiveBaseUrl,
        discoveredModels: models,
        selectedModel: models.some((m) => m.id === existing.selectedModel)
          ? existing.selectedModel
          : models[0]?.id || existing.selectedModel,
        lastProbedAt: new Date().toISOString()
      };
      return vault.saveLlmProviderConfig(updated);
    }
  );

  // Scheduler Jobs
  ipcMain.handle(IPC.JOBS_LIST, () => scheduler.listJobs());
  ipcMain.handle(IPC.JOBS_CANCEL, async (_e, jobId: string) => scheduler.cancelJob(jobId));
  ipcMain.handle(IPC.JOBS_DELETE, async (_e, jobId: string) => scheduler.deleteJob(jobId));
  ipcMain.handle(
    IPC.JOBS_SUBMIT,
    async (_e, payload: { node?: string; command: string; cwd?: string }) => {
      return scheduler.submitCommand({
        requestedNode: payload.node || 'auto',
        command: payload.command,
        cwd: payload.cwd,
        source: 'terminal',
        wait: false
      });
    }
  );

  // External Agent Interfaces
  ipcMain.handle(IPC.INTERFACES_STATUS, () => {
    const unlocked = vault.isUnlocked();
    const proxyCfg = unlocked
      ? vault.getSshProxyConfig()
      : { enabled: false, port: 2222, authorizedKeys: [] };
    const appRoot = app.getAppPath();
    return {
      httpPort: httpServer.getPort(),
      httpRunning: httpServer.isRunning(),
      mcpRunning: httpServer.isRunning(),
      sshProxyEnabled: proxyCfg.enabled,
      sshProxyPort: proxyCfg.port,
      sshProxyRunning: sshProxyServer.isRunning(),
      agentTokenPreview: unlocked ? `${vault.getAgentApiToken().slice(0, 8)}...` : undefined,
      authorizedKeyCount: proxyCfg.authorizedKeys.length,
      cliScriptPath: path.join(appRoot, 'bin', 'ssh-dispatch.mjs'),
      mcpScriptPath: path.join(appRoot, 'bin', 'ssh-dispatch-mcp.mjs')
    };
  });

  ipcMain.handle(
    IPC.INTERFACES_UPDATE_SSH_PROXY,
    async (_e, payload: { enabled: boolean; port: number }) => {
      await vault.updateSshProxySettings(payload.enabled, payload.port);
      if (payload.enabled) {
        await sshProxyServer.start(payload.port);
      } else {
        await sshProxyServer.stop();
      }
      return {
        enabled: payload.enabled,
        port: sshProxyServer.getPort(),
        running: sshProxyServer.isRunning()
      };
    }
  );

  ipcMain.handle(IPC.INTERFACES_LIST_SSH_KEYS, () => {
    return vault.getSshProxyConfig().authorizedKeys;
  });

  ipcMain.handle(
    IPC.INTERFACES_ADD_SSH_KEY,
    async (_e, payload: { label: string; publicKey: string }) => {
      const fingerprint = computeSshKeyFingerprint(payload.publicKey.trim());
      const entry: SshAuthorizedKeyEntry = {
        id: crypto.randomUUID(),
        label: payload.label.trim() || 'Agent Key',
        publicKey: payload.publicKey.trim(),
        fingerprint,
        addedAt: new Date().toISOString()
      };
      return vault.addSshAuthorizedKey(entry);
    }
  );

  ipcMain.handle(IPC.INTERFACES_REMOVE_SSH_KEY, async (_e, id: string) => {
    return vault.removeSshAuthorizedKey(id);
  });

  ipcMain.handle(IPC.INTERFACES_IMPORT_LOCAL_SSH_KEYS, async () => {
    const sshDir = path.join(os.homedir(), '.ssh');
    const files = await fs.readdir(sshDir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.pub')) continue;
      const content = await fs.readFile(path.join(sshDir, file), 'utf8').catch(() => '');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        try {
          const fingerprint = computeSshKeyFingerprint(trimmed);
          await vault.addSshAuthorizedKey({
            id: crypto.randomUUID(),
            label: `Local ${file}`,
            publicKey: trimmed,
            fingerprint,
            addedAt: new Date().toISOString()
          });
        } catch {
          // ignore unparseable key lines
        }
      }
    }
    return vault.getSshProxyConfig().authorizedKeys;
  });

  ipcMain.handle(IPC.INTERFACES_OPEN_EXTERNAL, async (_e, targetUrl: string) => {
    if (/^(https?:|otpauth:)/i.test(targetUrl)) {
      await shell.openExternal(targetUrl);
    }
  });

  return {
    vault,
    passkeyServer,
    sessionManager,
    scheduler,
    httpServer,
    sshProxyServer,
    shutdown: async () => {
      scheduler.dispose();
      sessionManager.disconnectAll();
      await sshProxyServer.stop();
      await httpServer.stop();
      await passkeyServer.stop();
    }
  };
}
