import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipcChannels';
import type {
  ExternalInterfaceStatus,
  HostConnectionStatus,
  LlmProviderType,
  LockPolicy,
  NodeTelemetry,
  OsProbeResult,
  PasskeySummary,
  PublicHostInfo,
  PublicLlmProviderConfig,
  ScheduledJob,
  SshAuthorizedKeyEntry,
  SystemSshCheckResult,
  SystemSshHostCandidate,
  VaultStatus
} from '../shared/types';
import type { SshTargetConnectionInput } from '../main/ssh/osProbe';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, data: T) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  // Vault & Auth
  getVaultStatus: (): Promise<VaultStatus> => ipcRenderer.invoke(IPC.VAULT_STATUS),
  initVault: (masterPassword: string, lockPolicy?: LockPolicy): Promise<{ recoveryKey: string; status: VaultStatus }> =>
    ipcRenderer.invoke(IPC.VAULT_INIT, { masterPassword, lockPolicy }),
  unlockWithPassword: (password: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_UNLOCK_PASSWORD, password),
  unlockWithRecovery: (recoveryKey: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_UNLOCK_RECOVERY, recoveryKey),
  unlockWithTotp: (code: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_UNLOCK_TOTP, code),
  startPasskeyUnlock: (purpose: 'unlock' | 'admin' = 'unlock'): Promise<{ url: string; ticketId: string }> =>
    ipcRenderer.invoke(IPC.VAULT_START_PASSKEY_UNLOCK, purpose),
  lockVault: (): Promise<VaultStatus> => ipcRenderer.invoke(IPC.VAULT_LOCK),
  touchActivity: (): Promise<void> => ipcRenderer.invoke(IPC.VAULT_TOUCH_ACTIVITY),
  setLockPolicy: (policy: LockPolicy): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_SET_LOCK_POLICY, policy),

  // Vault Admin
  openVaultAdmin: (input: { method: 'password' | 'totp' | 'recovery'; secret: string }): Promise<{ adminToken: string; status: VaultStatus }> =>
    ipcRenderer.invoke(IPC.VAULT_OPEN_ADMIN, input),
  closeVaultAdmin: (): Promise<VaultStatus> => ipcRenderer.invoke(IPC.VAULT_CLOSE_ADMIN),
  getHostSudoPassword: (hostId: string, adminToken: string): Promise<string> =>
    ipcRenderer.invoke(IPC.VAULT_GET_HOST_SUDO, { hostId, adminToken }),
  updateHostSudoPassword: (hostId: string, sudoPassword: string, adminToken: string): Promise<PublicHostInfo> =>
    ipcRenderer.invoke(IPC.VAULT_UPDATE_HOST_SUDO, { hostId, sudoPassword, adminToken }),
  resetMasterPassword: (newPassword: string, adminToken: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_RESET_PASSWORD, { newPassword, adminToken }),
  listPasskeys: (adminToken: string): Promise<PasskeySummary[]> =>
    ipcRenderer.invoke(IPC.VAULT_LIST_PASSKEYS, adminToken),
  addPasskey: (label: string, adminToken: string): Promise<{ url: string; ticketId: string }> =>
    ipcRenderer.invoke(IPC.VAULT_ADD_PASSKEY, { label, adminToken }),
  replacePasskey: (passkeyId: string, label: string, adminToken: string): Promise<{ url: string; ticketId: string }> =>
    ipcRenderer.invoke(IPC.VAULT_REPLACE_PASSKEY, { passkeyId, label, adminToken }),
  removePasskey: (passkeyId: string, adminToken: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_REMOVE_PASSKEY, { passkeyId, adminToken }),
  setupTotp: (adminToken: string): Promise<{ secretBase32: string; otpauthUri: string; qrDataUrl: string }> =>
    ipcRenderer.invoke(IPC.VAULT_SETUP_TOTP, adminToken),
  enableTotp: (code: string, adminToken: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_ENABLE_TOTP, { code, adminToken }),
  disableTotp: (adminToken: string): Promise<VaultStatus> =>
    ipcRenderer.invoke(IPC.VAULT_DISABLE_TOTP, adminToken),
  openTotpIn1Password: (otpauthUri: string): Promise<void> =>
    ipcRenderer.invoke(IPC.VAULT_OPEN_TOTP_1PASSWORD, otpauthUri),
  regenerateRecoveryKey: (adminToken: string): Promise<{ recoveryKey: string; status: VaultStatus }> =>
    ipcRenderer.invoke(IPC.VAULT_REGENERATE_RECOVERY, adminToken),
  getAgentToken: (adminToken: string): Promise<string> =>
    ipcRenderer.invoke(IPC.VAULT_GET_AGENT_TOKEN, adminToken),
  rotateAgentToken: (adminToken: string): Promise<string> =>
    ipcRenderer.invoke(IPC.VAULT_ROTATE_AGENT_TOKEN, adminToken),

  // Hosts & SSH
  listHosts: (): Promise<PublicHostInfo[]> => ipcRenderer.invoke(IPC.HOSTS_LIST),
  listHostStatuses: (): Promise<HostConnectionStatus[]> => ipcRenderer.invoke(IPC.HOSTS_STATUS_LIST),
  probeHostOs: (input: SshTargetConnectionInput): Promise<OsProbeResult> =>
    ipcRenderer.invoke(IPC.HOSTS_PROBE, input),
  verifyHostSudo: (ssh: SshTargetConnectionInput, sudoPassword: string): Promise<{ valid: boolean; passwordless: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC.HOSTS_VERIFY_SUDO, { ssh, sudoPassword }),
  addHost: (payload: {
    name: string;
    host: string;
    port: number;
    username: string;
    authMethod: 'password' | 'privateKey';
    password?: string;
    privateKey?: string;
    passphrase?: string;
    sudoPassword: string;
  }): Promise<{ mounted: boolean; host?: PublicHostInfo; probe: OsProbeResult; sudoError?: string }> =>
    ipcRenderer.invoke(IPC.HOSTS_ADD, payload),
  removeHost: (hostId: string): Promise<PublicHostInfo[]> => ipcRenderer.invoke(IPC.HOSTS_REMOVE, hostId),
  connectHost: (hostId: string): Promise<HostConnectionStatus> => ipcRenderer.invoke(IPC.HOSTS_CONNECT, hostId),
  disconnectHost: (hostId: string): Promise<HostConnectionStatus | undefined> =>
    ipcRenderer.invoke(IPC.HOSTS_DISCONNECT, hostId),
  reconnectHost: (hostId: string): Promise<HostConnectionStatus> => ipcRenderer.invoke(IPC.HOSTS_RECONNECT, hostId),
  setSmartIntercept: (hostId: string, enabled: boolean): Promise<PublicHostInfo> =>
    ipcRenderer.invoke(IPC.HOSTS_SET_SMART_INTERCEPT, { hostId, enabled }),
  checkSystemSshConfig: (): Promise<SystemSshCheckResult> =>
    ipcRenderer.invoke(IPC.HOSTS_CHECK_SYSTEM_SSH),
  ackSystemSshHosts: (configKeys: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.HOSTS_ACK_SYSTEM_SSH, configKeys),
  importSystemSshHost: (payload: {
    candidate: SystemSshHostCandidate;
    authMethod: 'identityFile' | 'password';
    password?: string;
    passphrase?: string;
    sudoPassword: string;
  }): Promise<{ mounted: boolean; host?: PublicHostInfo; probe: OsProbeResult; sudoError?: string }> =>
    ipcRenderer.invoke(IPC.HOSTS_IMPORT_SYSTEM_SSH, payload),

  // Terminal & btop
  writeTerminal: (hostId: string, data: string): void => {
    ipcRenderer.send(IPC.TERM_WRITE, { hostId, data });
  },
  resizeTerminal: (hostId: string, cols: number, rows: number): void => {
    ipcRenderer.send(IPC.TERM_RESIZE, { hostId, cols, rows });
  },
  resizeBtop: (hostId: string, cols: number, rows: number): void => {
    ipcRenderer.send(IPC.BTOP_RESIZE, { hostId, cols, rows });
  },
  restartBtop: (hostId: string): Promise<void> => ipcRenderer.invoke(IPC.BTOP_RESTART, hostId),
  submitTerminalCommand: (hostId: string, command: string, cwd?: string): Promise<ScheduledJob> =>
    ipcRenderer.invoke(IPC.TERM_SUBMIT_COMMAND, { hostId, command, cwd }),

  // AI Providers
  listLlmProviders: (): Promise<PublicLlmProviderConfig[]> => ipcRenderer.invoke(IPC.LLM_LIST_PROVIDERS),
  getActiveLlmProvider: (): Promise<LlmProviderType> => ipcRenderer.invoke(IPC.LLM_GET_ACTIVE_PROVIDER),
  setActiveLlmProvider: (type: LlmProviderType): Promise<LlmProviderType> =>
    ipcRenderer.invoke(IPC.LLM_SET_ACTIVE_PROVIDER, type),
  saveLlmProvider: (payload: {
    type: LlmProviderType;
    enabled: boolean;
    apiKey?: string;
    baseUrl?: string;
    selectedModel?: string;
  }): Promise<PublicLlmProviderConfig> => ipcRenderer.invoke(IPC.LLM_SAVE_PROVIDER, payload),
  probeLlmModels: (payload: {
    type: LlmProviderType;
    apiKey?: string;
    baseUrl?: string;
  }): Promise<PublicLlmProviderConfig> => ipcRenderer.invoke(IPC.LLM_PROBE_MODELS, payload),

  // Scheduler Jobs
  listJobs: (): Promise<ScheduledJob[]> => ipcRenderer.invoke(IPC.JOBS_LIST),
  cancelJob: (jobId: string): Promise<ScheduledJob | undefined> => ipcRenderer.invoke(IPC.JOBS_CANCEL, jobId),
  deleteJob: (jobId: string): Promise<boolean> => ipcRenderer.invoke(IPC.JOBS_DELETE, jobId),
  submitJob: (payload: { node?: string; command: string; cwd?: string }): Promise<ScheduledJob> =>
    ipcRenderer.invoke(IPC.JOBS_SUBMIT, payload),

  // External Interfaces
  getInterfaceStatus: (): Promise<ExternalInterfaceStatus> => ipcRenderer.invoke(IPC.INTERFACES_STATUS),
  updateSshProxy: (enabled: boolean, port: number): Promise<{ enabled: boolean; port: number; running: boolean }> =>
    ipcRenderer.invoke(IPC.INTERFACES_UPDATE_SSH_PROXY, { enabled, port }),
  listSshAuthorizedKeys: (): Promise<SshAuthorizedKeyEntry[]> => ipcRenderer.invoke(IPC.INTERFACES_LIST_SSH_KEYS),
  addSshAuthorizedKey: (label: string, publicKey: string): Promise<SshAuthorizedKeyEntry[]> =>
    ipcRenderer.invoke(IPC.INTERFACES_ADD_SSH_KEY, { label, publicKey }),
  removeSshAuthorizedKey: (id: string): Promise<SshAuthorizedKeyEntry[]> =>
    ipcRenderer.invoke(IPC.INTERFACES_REMOVE_SSH_KEY, id),
  importLocalSshKeys: (): Promise<SshAuthorizedKeyEntry[]> =>
    ipcRenderer.invoke(IPC.INTERFACES_IMPORT_LOCAL_SSH_KEYS),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.INTERFACES_OPEN_EXTERNAL, url),

  // Events
  onVaultStatus: (cb: (status: VaultStatus) => void) => subscribe<VaultStatus>(IPC.EVT_VAULT_STATUS, cb),
  onAdminToken: (cb: (token: string) => void) => subscribe<string>(IPC.EVT_ADMIN_TOKEN, cb),
  onPasskeyCeremonyDone: (
    cb: (payload: { mode: 'register' | 'authenticate'; purpose?: 'unlock' | 'admin' }) => void
  ) =>
    subscribe<{ mode: 'register' | 'authenticate'; purpose?: 'unlock' | 'admin' }>(
      IPC.EVT_PASSKEY_CEREMONY_DONE,
      cb
    ),
  onHostStatus: (cb: (status: HostConnectionStatus) => void) =>
    subscribe<HostConnectionStatus>(IPC.EVT_HOST_STATUS, cb),
  onTelemetry: (cb: (telemetry: NodeTelemetry) => void) =>
    subscribe<NodeTelemetry>(IPC.EVT_TELEMETRY, cb),
  onTermData: (cb: (payload: { hostId: string; data: string }) => void) =>
    subscribe<{ hostId: string; data: string }>(IPC.EVT_TERM_DATA, cb),
  onBtopData: (cb: (payload: { hostId: string; data: string }) => void) =>
    subscribe<{ hostId: string; data: string }>(IPC.EVT_BTOP_DATA, cb),
  onJobUpdate: (cb: (job: ScheduledJob) => void) => subscribe<ScheduledJob>(IPC.EVT_JOB_UPDATE, cb),
  onJobDeleted: (cb: (jobId: string) => void) => subscribe<string>(IPC.EVT_JOB_DELETED, cb),
  onAlert: (cb: (alert: { level: 'info' | 'warn' | 'error'; hostId?: string; messageZh: string; messageEn: string }) => void) =>
    subscribe<{ level: 'info' | 'warn' | 'error'; hostId?: string; messageZh: string; messageEn: string }>(IPC.EVT_ALERT, cb)
};

export type SshDispatchBridge = typeof api;
contextBridge.exposeInMainWorld('sshDispatch', api);
