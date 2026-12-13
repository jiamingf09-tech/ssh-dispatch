export type Locale = 'zh' | 'en';

export type LockMode = 'on_close_only' | 'timed';
export type TimerBasis = 'idle' | 'elapsed';

export interface LockPolicy {
  lockMode: LockMode;
  lockAfterMinutes: number;
  timerBasis: TimerBasis;
}

export interface PasskeySummary {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  vaultAdminUnlocked: boolean;
  vaultAdminExpiresAt?: number;
  hasPassword: boolean;
  hasRecoveryKey: boolean;
  totpEnabled: boolean;
  passkeys: PasskeySummary[];
  lockPolicy: LockPolicy;
  machineIdShort: string;
}

export type SshAuthMethod = 'password' | 'privateKey';

export interface SshHostConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  sudoPassword: string;
  detectedOs: string;
  detectedArch: 'x86_64' | 'aarch64';
  osPrettyName?: string;
  cpuCores?: number;
  totalRamMB?: number;
  gpuNames?: string[];
  btopInstalled?: boolean;
  smartIntercept?: boolean;
  autoConnect?: boolean;
  disconnectedReason?: 'manual' | 'powered_off';
  createdAt: string;
}

export interface PublicHostInfo {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  hasSudoPassword: boolean;
  detectedOs: string;
  detectedArch: 'x86_64' | 'aarch64';
  osPrettyName?: string;
  cpuCores?: number;
  totalRamMB?: number;
  gpuNames?: string[];
  btopInstalled?: boolean;
  smartIntercept: boolean;
  autoConnect: boolean;
  disconnectedReason?: 'manual' | 'powered_off';
  createdAt: string;
}

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'timeout'
  | 'reconnecting'
  | 'error';

export interface HostConnectionStatus {
  hostId: string;
  state: ConnectionState;
  reconnectAttempt: number;
  nextRetryMs?: number;
  messageZh?: string;
  messageEn?: string;
  lastConnectedAt?: number;
  btopState: 'idle' | 'installing' | 'running' | 'error';
  btopMessage?: string;
}

export interface GpuTelemetry {
  index: number;
  name: string;
  utilizationPercent: number;
  memoryUsedMB: number;
  memoryTotalMB: number;
  temperatureC?: number;
}

export interface NodeTelemetry {
  hostId: string;
  timestamp: number;
  cpuCores: number;
  cpuPercent: number;
  ramUsedMB: number;
  ramTotalMB: number;
  loadAvg1m: number;
  loadAvg5m: number;
  loadAvg15m: number;
  gpus: GpuTelemetry[];
}

export type LlmProviderType = 'openai' | 'anthropic' | 'deepseek';

export interface LlmModelInfo {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens?: number;
  providerType: LlmProviderType;
}

export interface LlmProviderConfig {
  type: LlmProviderType;
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  selectedModel: string;
  discoveredModels: LlmModelInfo[];
  lastProbedAt?: string;
}

export interface PublicLlmProviderConfig {
  type: LlmProviderType;
  enabled: boolean;
  hasApiKey: boolean;
  maskedApiKey: string;
  baseUrl: string;
  selectedModel: string;
  discoveredModels: LlmModelInfo[];
  lastProbedAt?: string;
}

export interface ResourceEstimate {
  cpuCores: number;
  cpuPercent: number;
  ramMB: number;
  requiresGpu: boolean;
  gpuConfidence: 'explicit' | 'likely' | 'none';
  gpuCount: number;
  vramMB: number;
  estimatedDurationSec: number;
  durationLabel: string;
}

export type SchedulingDecisionType =
  | 'RUN_NOW'
  | 'QUEUE'
  | 'ROUTE_NODE'
  | 'PROBE_GPU_MISMATCH';

export interface PiSchedulingAnalysis {
  resourceEstimate: ResourceEstimate;
  decision: SchedulingDecisionType;
  targetNodeId: string;
  canCoRunWithExisting: boolean;
  explanationZh: string;
  explanationEn: string;
  source: 'pi_agent' | 'heuristic_fallback';
}

export type JobStatus =
  | 'analyzing'
  | 'queued'
  | 'probing_gpu'
  | 'running'
  | 'completed'
  | 'failed'
  | 'terminated_gpu_mismatch'
  | 'cancelled';

export type JobSource = 'terminal' | 'http_api' | 'cli' | 'mcp' | 'ssh_proxy';

export interface ScheduledJob {
  id: string;
  command: string;
  cwd?: string;
  requestedNode: string;
  resolvedNodeId?: string;
  resolvedNodeName?: string;
  source: JobSource;
  status: JobStatus;
  tier: 'query' | 'compute';
  queuePosition?: number;
  analysis?: PiSchedulingAnalysis;
  bilingualReportZh?: string;
  bilingualReportEn?: string;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface ExternalInterfaceStatus {
  httpPort: number;
  httpRunning: boolean;
  mcpRunning: boolean;
  sshProxyEnabled: boolean;
  sshProxyPort: number;
  sshProxyRunning: boolean;
  agentTokenPreview?: string;
  authorizedKeyCount: number;
  cliScriptPath?: string;
  mcpScriptPath?: string;
}

export interface SshAuthorizedKeyEntry {
  id: string;
  label: string;
  publicKey: string;
  fingerprint: string;
  addedAt: string;
}

export interface OsProbeResult {
  allowed: boolean;
  detectedOs: string;
  detectedArch: 'x86_64' | 'aarch64' | 'unknown';
  osPrettyName?: string;
  cpuCores?: number;
  totalRamMB?: number;
  gpuNames?: string[];
  warningZh?: string;
  warningEn?: string;
}

export interface SystemSshHostCandidate {
  configKey: string;
  alias: string;
  host: string;
  port: number;
  username: string;
  identityFile?: string;
  proxyJump?: string;
  sourceFile: string;
  alreadyMounted: boolean;
  isNew: boolean;
}

export interface SystemSshCheckResult {
  candidates: SystemSshHostCandidate[];
  shouldAutoPrompt: boolean;
  promptReason: 'first_time' | 'new_added' | 'none';
}
