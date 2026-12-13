import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  LlmProviderConfig,
  LlmProviderType,
  LockPolicy,
  PasskeySummary,
  PublicHostInfo,
  PublicLlmProviderConfig,
  SshAuthorizedKeyEntry,
  SshHostConfig,
  VaultStatus
} from '../../shared/types';
import {
  decryptVaultPayload,
  encryptVaultPayload,
  generateRecoveryKey,
  normalizeRecoveryKey,
  unwrapDekWithSecret,
  wrapDekWithSecret,
  type EncryptedVaultFile,
  type PasskeySlotRecord
} from './cryptoEnvelope';
import { MachineKeyProvider, type SafeStorageAdapter } from './machineKey';
import { generateTotpSetup, verifyTotpCode, type TotpSetupBundle } from './totpService';

export interface VaultPayloadData {
  hosts: SshHostConfig[];
  llmProviders: Record<LlmProviderType, LlmProviderConfig>;
  activeLlmProvider: LlmProviderType;
  totpSecret?: string;
  agentApiToken: string;
  sshProxyEnabled: boolean;
  sshProxyPort: number;
  sshProxyHostKeyPem: string;
  sshAuthorizedKeys: SshAuthorizedKeyEntry[];
  sshConfigPromptInitialized?: boolean;
  seenSystemSshHostKeys?: string[];
}

function createDefaultProviders(): Record<LlmProviderType, LlmProviderConfig> {
  return {
    openai: {
      type: 'openai',
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.openai.com/v1',
      selectedModel: 'gpt-4o',
      discoveredModels: []
    },
    anthropic: {
      type: 'anthropic',
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.anthropic.com',
      selectedModel: 'claude-sonnet-4-20250514',
      discoveredModels: []
    },
    deepseek: {
      type: 'deepseek',
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      selectedModel: 'deepseek-chat',
      discoveredModels: []
    }
  };
}

function generateEphemeralSshHostKeyPem(): string {
  const { privateKey } = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  // ssh2 supports OpenSSH or PKCS1/PKCS8 keys; generate RSA 2048 PKCS1 for widest ssh2 compatibility
  void privateKey;
  const rsa = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  return rsa.privateKey;
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export class VaultService {
  private readonly vaultFilePath: string;
  private readonly machineKeys: MachineKeyProvider;
  private vaultFile: EncryptedVaultFile | null = null;
  private dek: Buffer | null = null;
  private payload: VaultPayloadData | null = null;
  private pendingTotpSetupSecret: string | null = null;

  private adminToken: string | null = null;
  private adminExpiresAt = 0;

  private unlockedAt = 0;
  private lastActivityAt = 0;
  private autoLockTimer: NodeJS.Timeout | null = null;
  private onLockChanged?: (status: VaultStatus) => void;

  constructor(options: {
    dataDir: string;
    hardwareUuid?: string;
    safeStorage?: SafeStorageAdapter;
    onLockChanged?: (status: VaultStatus) => void;
  }) {
    this.vaultFilePath = path.join(options.dataDir, 'vault.enc.json');
    this.machineKeys = new MachineKeyProvider({
      dataDir: options.dataDir,
      hardwareUuid: options.hardwareUuid,
      safeStorage: options.safeStorage
    });
    this.onLockChanged = options.onLockChanged;
  }

  setOnLockChanged(cb: (status: VaultStatus) => void): void {
    this.onLockChanged = cb;
  }

  async loadMetadata(): Promise<void> {
    try {
      const raw = await fs.readFile(this.vaultFilePath, 'utf8');
      this.vaultFile = JSON.parse(raw) as EncryptedVaultFile;
    } catch {
      this.vaultFile = null;
    }
  }

  isInitialized(): boolean {
    return this.vaultFile !== null;
  }

  isUnlocked(): boolean {
    return this.dek !== null && this.payload !== null;
  }

  isAdminUnlocked(): boolean {
    if (!this.isUnlocked() || !this.adminToken) return false;
    if (Date.now() > this.adminExpiresAt) {
      this.adminToken = null;
      this.adminExpiresAt = 0;
      return false;
    }
    return true;
  }

  getStatus(): VaultStatus {
    const passkeys: PasskeySummary[] = (this.vaultFile?.passkeySlots ?? []).map((p) => ({
      id: p.id,
      label: p.label,
      createdAt: p.createdAt,
      lastUsedAt: p.lastUsedAt
    }));

    return {
      initialized: this.isInitialized(),
      unlocked: this.isUnlocked(),
      vaultAdminUnlocked: this.isAdminUnlocked(),
      vaultAdminExpiresAt: this.isAdminUnlocked() ? this.adminExpiresAt : undefined,
      hasPassword: Boolean(this.vaultFile?.passwordSlot),
      hasRecoveryKey: Boolean(this.vaultFile?.recoverySlot),
      totpEnabled: Boolean(this.vaultFile?.totpSlot?.enabled),
      passkeys,
      lockPolicy: this.vaultFile?.lockPolicy ?? {
        lockMode: 'timed',
        lockAfterMinutes: 30,
        timerBasis: 'idle'
      },
      machineIdShort: this.machineKeys.getHardwareUuidShort()
    };
  }

  async initialize(
    masterPassword: string,
    lockPolicy?: LockPolicy
  ): Promise<{ recoveryKey: string; status: VaultStatus }> {
    if (masterPassword.length < 6) {
      throw new Error('Master password must be at least 6 characters');
    }
    const machineKey = await this.machineKeys.getMachineBindingKey();
    const dek = crypto.randomBytes(32);
    const recoveryKey = generateRecoveryKey();
    const normalizedRecovery = normalizeRecoveryKey(recoveryKey);

    const initialPayload: VaultPayloadData = {
      hosts: [],
      llmProviders: createDefaultProviders(),
      activeLlmProvider: 'deepseek',
      agentApiToken: crypto.randomBytes(24).toString('hex'),
      sshProxyEnabled: true,
      sshProxyPort: 2222,
      sshProxyHostKeyPem: generateEphemeralSshHostKeyPem(),
      sshAuthorizedKeys: []
    };

    const passwordSlot = wrapDekWithSecret(dek, masterPassword, machineKey);
    const recoverySlot = wrapDekWithSecret(dek, normalizedRecovery, machineKey);
    const encryptedPayload = encryptVaultPayload(JSON.stringify(initialPayload), dek, machineKey);

    const file: EncryptedVaultFile = {
      version: 1,
      lockPolicy: lockPolicy ?? {
        lockMode: 'timed',
        lockAfterMinutes: 30,
        timerBasis: 'idle'
      },
      passwordSlot,
      recoverySlot,
      passkeySlots: [],
      payload: encryptedPayload
    };

    await fs.mkdir(path.dirname(this.vaultFilePath), { recursive: true });
    await fs.writeFile(this.vaultFilePath, JSON.stringify(file, null, 2), { mode: 0o600 });

    this.vaultFile = file;
    this.dek = dek;
    this.payload = initialPayload;
    this.markUnlocked();

    return { recoveryKey, status: this.getStatus() };
  }

  async unlockWithPassword(masterPassword: string): Promise<VaultStatus> {
    if (!this.vaultFile) await this.loadMetadata();
    if (!this.vaultFile) throw new Error('Vault not initialized');

    const machineKey = await this.machineKeys.getMachineBindingKey();
    const dek = unwrapDekWithSecret(this.vaultFile.passwordSlot, masterPassword, machineKey);
    const plain = decryptVaultPayload(this.vaultFile.payload, dek, machineKey);

    this.dek = dek;
    this.payload = JSON.parse(plain) as VaultPayloadData;
    this.markUnlocked();
    return this.getStatus();
  }

  async unlockWithRecoveryKey(recoveryKey: string): Promise<VaultStatus> {
    if (!this.vaultFile) await this.loadMetadata();
    if (!this.vaultFile) throw new Error('Vault not initialized');

    const machineKey = await this.machineKeys.getMachineBindingKey();
    const normalized = normalizeRecoveryKey(recoveryKey);
    const dek = unwrapDekWithSecret(this.vaultFile.recoverySlot, normalized, machineKey);
    const plain = decryptVaultPayload(this.vaultFile.payload, dek, machineKey);

    this.dek = dek;
    this.payload = JSON.parse(plain) as VaultPayloadData;
    this.markUnlocked();
    return this.getStatus();
  }

  async unlockWithTotp(code: string): Promise<VaultStatus> {
    if (!this.vaultFile) await this.loadMetadata();
    if (!this.vaultFile?.totpSlot?.enabled) {
      throw new Error('TOTP is not enabled on this vault');
    }
    const machineKey = await this.machineKeys.getMachineBindingKey();
    const unlockSecretHex = this.machineKeys.unsealSecret(this.vaultFile.totpSlot.sealedUnlockSecret);
    const candidateDek = unwrapDekWithSecret(
      this.vaultFile.totpSlot.wrappedDek,
      Buffer.from(unlockSecretHex, 'hex'),
      machineKey
    );

    const plain = decryptVaultPayload(this.vaultFile.payload, candidateDek, machineKey);
    const candidatePayload = JSON.parse(plain) as VaultPayloadData;
    if (!candidatePayload.totpSecret) {
      candidateDek.fill(0);
      throw new Error('TOTP secret missing in vault');
    }

    const res = verifyTotpCode(
      candidatePayload.totpSecret,
      code,
      this.vaultFile.totpSlot.lastVerifiedStep
    );
    if (!res.valid) {
      candidateDek.fill(0);
      throw new Error(res.reason || 'Invalid TOTP code');
    }

    this.vaultFile.totpSlot.lastVerifiedStep = res.step;
    this.dek = candidateDek;
    this.payload = candidatePayload;
    await this.persistVaultFile();
    this.markUnlocked();
    return this.getStatus();
  }

  listPasskeyCredentials(): PasskeySlotRecord[] {
    return this.vaultFile?.passkeySlots ?? [];
  }

  async unlockWithVerifiedPasskey(credentialId: string, newCounter: number): Promise<VaultStatus> {
    if (!this.vaultFile) await this.loadMetadata();
    if (!this.vaultFile) throw new Error('Vault not initialized');
    const slot = this.vaultFile.passkeySlots.find((p) => p.credentialId === credentialId);
    if (!slot) throw new Error('Passkey slot not found');

    const machineKey = await this.machineKeys.getMachineBindingKey();
    const secretHex = this.machineKeys.unsealSecret(slot.sealedSecret);
    const dek = unwrapDekWithSecret(slot.wrappedDek, Buffer.from(secretHex, 'hex'), machineKey);
    const plain = decryptVaultPayload(this.vaultFile.payload, dek, machineKey);

    slot.counter = newCounter;
    slot.lastUsedAt = new Date().toISOString();
    this.dek = dek;
    this.payload = JSON.parse(plain) as VaultPayloadData;
    await this.persistVaultFile();
    this.markUnlocked();
    return this.getStatus();
  }

  lock(): VaultStatus {
    if (this.dek) {
      this.dek.fill(0);
      this.dek = null;
    }
    this.payload = null;
    this.adminToken = null;
    this.adminExpiresAt = 0;
    this.pendingTotpSetupSecret = null;
    if (this.autoLockTimer) {
      clearInterval(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  async setLockPolicy(policy: LockPolicy): Promise<VaultStatus> {
    this.requireUnlocked();
    if (!this.vaultFile) throw new Error('Vault missing');
    this.vaultFile.lockPolicy = {
      lockMode: policy.lockMode,
      lockAfterMinutes: Math.max(1, Math.min(1440, Math.round(policy.lockAfterMinutes || 15))),
      timerBasis: policy.timerBasis
    };
    await this.persistVaultFile();
    this.startAutoLockWatcher();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  // --- Vault Admin Gate (Settings -> 保险箱) ---

  async openAdminSession(input: {
    method: 'password' | 'totp' | 'recovery';
    secret: string;
  }): Promise<{ adminToken: string; status: VaultStatus }> {
    this.requireUnlocked();
    if (!this.vaultFile || !this.payload) throw new Error('Vault not loaded');
    const machineKey = await this.machineKeys.getMachineBindingKey();

    if (input.method === 'password') {
      const checkDek = unwrapDekWithSecret(this.vaultFile.passwordSlot, input.secret, machineKey);
      checkDek.fill(0);
    } else if (input.method === 'recovery') {
      const checkDek = unwrapDekWithSecret(
        this.vaultFile.recoverySlot,
        normalizeRecoveryKey(input.secret),
        machineKey
      );
      checkDek.fill(0);
    } else if (input.method === 'totp') {
      if (!this.vaultFile.totpSlot?.enabled || !this.payload.totpSecret) {
        throw new Error('TOTP is not enabled');
      }
      const res = verifyTotpCode(
        this.payload.totpSecret,
        input.secret,
        this.vaultFile.totpSlot.lastVerifiedStep
      );
      if (!res.valid) {
        throw new Error(res.reason || 'Invalid TOTP code');
      }
      this.vaultFile.totpSlot.lastVerifiedStep = res.step;
      await this.persistVaultFile();
    }

    return this.grantAdminToken();
  }

  grantAdminToken(): { adminToken: string; status: VaultStatus } {
    this.requireUnlocked();
    this.adminToken = crypto.randomBytes(24).toString('hex');
    this.adminExpiresAt = Date.now() + 5 * 60_000;
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return { adminToken: this.adminToken, status };
  }

  closeAdminSession(): VaultStatus {
    this.adminToken = null;
    this.adminExpiresAt = 0;
    this.pendingTotpSetupSecret = null;
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  requireAdmin(token?: string): void {
    this.requireUnlocked();
    if (!this.isAdminUnlocked() || !token || token !== this.adminToken) {
      throw new Error('Vault Admin re-authentication required (保险箱需要重新验证密钥)');
    }
  }

  // --- Admin-Gated Sensitive Operations ---

  getHostSudoPasswordAdmin(hostId: string, adminToken: string): string {
    this.requireAdmin(adminToken);
    const host = this.requirePayload().hosts.find((h) => h.id === hostId);
    if (!host) throw new Error('Host not found');
    return host.sudoPassword;
  }

  async updateHostSudoPasswordAdmin(
    hostId: string,
    newSudoPassword: string,
    adminToken: string
  ): Promise<PublicHostInfo> {
    this.requireAdmin(adminToken);
    const payload = this.requirePayload();
    const host = payload.hosts.find((h) => h.id === hostId);
    if (!host) throw new Error('Host not found');
    host.sudoPassword = newSudoPassword;
    await this.savePayload();
    return this.toPublicHost(host);
  }

  async resetMasterPasswordAdmin(newPassword: string, adminToken: string): Promise<VaultStatus> {
    this.requireAdmin(adminToken);
    if (newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters');
    }
    const machineKey = await this.machineKeys.getMachineBindingKey();
    this.vaultFile!.passwordSlot = wrapDekWithSecret(this.dek!, newPassword, machineKey);
    await this.persistVaultFile();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  async regenerateRecoveryKeyAdmin(adminToken: string): Promise<{ recoveryKey: string; status: VaultStatus }> {
    this.requireAdmin(adminToken);
    const machineKey = await this.machineKeys.getMachineBindingKey();
    const recoveryKey = generateRecoveryKey();
    this.vaultFile!.recoverySlot = wrapDekWithSecret(
      this.dek!,
      normalizeRecoveryKey(recoveryKey),
      machineKey
    );
    await this.persistVaultFile();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return { recoveryKey, status };
  }

  async registerPasskeySlotAdmin(params: {
    label: string;
    credentialId: string;
    publicKeyBase64Url: string;
    counter: number;
    transports?: string[];
    replacePasskeyId?: string;
    adminToken?: string; // optional when invoked immediately from loopback after admin ceremony
  }): Promise<PasskeySummary> {
    if (params.adminToken !== undefined) {
      this.requireAdmin(params.adminToken);
    } else {
      this.requireUnlocked();
      if (!this.isAdminUnlocked()) {
        throw new Error('Vault Admin re-authentication required');
      }
    }

    const machineKey = await this.machineKeys.getMachineBindingKey();
    const secretBuf = crypto.randomBytes(32);
    const sealedSecret = this.machineKeys.sealSecret(secretBuf.toString('hex'));
    const wrappedDek = wrapDekWithSecret(this.dek!, secretBuf, machineKey);
    secretBuf.fill(0);

    const record: PasskeySlotRecord = {
      id: params.replacePasskeyId || crypto.randomUUID(),
      label: params.label || '1Password Passkey',
      credentialId: params.credentialId,
      publicKeyBase64Url: params.publicKeyBase64Url,
      counter: params.counter,
      transports: params.transports,
      createdAt: new Date().toISOString(),
      sealedSecret,
      wrappedDek
    };

    const slots = this.vaultFile!.passkeySlots;
    if (params.replacePasskeyId) {
      const idx = slots.findIndex((s) => s.id === params.replacePasskeyId);
      if (idx >= 0) {
        slots[idx] = record;
      } else {
        slots.push(record);
      }
    } else {
      slots.push(record);
    }

    await this.persistVaultFile();
    this.onLockChanged?.(this.getStatus());
    return {
      id: record.id,
      label: record.label,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt
    };
  }

  async removePasskeyAdmin(passkeyId: string, adminToken: string): Promise<VaultStatus> {
    this.requireAdmin(adminToken);
    this.vaultFile!.passkeySlots = this.vaultFile!.passkeySlots.filter((p) => p.id !== passkeyId);
    await this.persistVaultFile();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  async setupTotpAdmin(adminToken: string): Promise<TotpSetupBundle> {
    this.requireAdmin(adminToken);
    const bundle = await generateTotpSetup('MasterVault');
    this.pendingTotpSetupSecret = bundle.secretBase32;
    return bundle;
  }

  async enableTotpAdmin(code: string, adminToken: string): Promise<VaultStatus> {
    this.requireAdmin(adminToken);
    if (!this.pendingTotpSetupSecret) {
      throw new Error('No pending TOTP setup in progress');
    }
    const check = verifyTotpCode(this.pendingTotpSetupSecret, code, -1);
    if (!check.valid) {
      throw new Error(check.reason || 'Invalid 6-digit TOTP code');
    }

    const machineKey = await this.machineKeys.getMachineBindingKey();
    const unlockSecret = crypto.randomBytes(32);
    const sealedUnlockSecret = this.machineKeys.sealSecret(unlockSecret.toString('hex'));
    const wrappedDek = wrapDekWithSecret(this.dek!, unlockSecret, machineKey);
    unlockSecret.fill(0);

    const payload = this.requirePayload();
    payload.totpSecret = this.pendingTotpSetupSecret;
    this.pendingTotpSetupSecret = null;

    this.vaultFile!.totpSlot = {
      enabled: true,
      iv: '',
      tag: '',
      ciphertext: '',
      sealedUnlockSecret,
      wrappedDek,
      lastVerifiedStep: check.step
    };

    await this.savePayload();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  async disableTotpAdmin(adminToken: string): Promise<VaultStatus> {
    this.requireAdmin(adminToken);
    const payload = this.requirePayload();
    delete payload.totpSecret;
    delete this.vaultFile!.totpSlot;
    await this.savePayload();
    const status = this.getStatus();
    this.onLockChanged?.(status);
    return status;
  }

  // --- Host, LLM & Interface Vault Data ---

  listPublicHosts(): PublicHostInfo[] {
    if (!this.isUnlocked()) return [];
    return this.requirePayload().hosts.map((h) => this.toPublicHost(h));
  }

  getHostConfig(hostId: string): SshHostConfig | undefined {
    if (!this.isUnlocked()) return undefined;
    return this.requirePayload().hosts.find((h) => h.id === hostId);
  }

  getAllHostConfigs(): SshHostConfig[] {
    if (!this.isUnlocked()) return [];
    return [...this.requirePayload().hosts];
  }

  async addOrUpdateHost(host: SshHostConfig): Promise<PublicHostInfo> {
    this.requireUnlocked();
    const payload = this.requirePayload();
    const idx = payload.hosts.findIndex((h) => h.id === host.id);
    if (idx >= 0) {
      payload.hosts[idx] = host;
    } else {
      payload.hosts.push(host);
    }
    await this.savePayload();
    return this.toPublicHost(host);
  }

  async removeHost(hostId: string): Promise<void> {
    this.requireUnlocked();
    const payload = this.requirePayload();
    payload.hosts = payload.hosts.filter((h) => h.id !== hostId);
    await this.savePayload();
  }

  async setHostAutoConnect(
    hostId: string,
    autoConnect: boolean,
    disconnectedReason?: 'manual' | 'powered_off'
  ): Promise<PublicHostInfo | undefined> {
    if (!this.isUnlocked()) return undefined;
    const payload = this.requirePayload();
    const host = payload.hosts.find((h) => h.id === hostId);
    if (!host) return undefined;
    host.autoConnect = autoConnect;
    host.disconnectedReason = autoConnect ? undefined : disconnectedReason ?? 'manual';
    await this.savePayload();
    return this.toPublicHost(host);
  }

  getSystemSshPromptState(): { initialized: boolean; seenKeys: Set<string> } {
    this.requireUnlocked();
    const payload = this.requirePayload();
    return {
      initialized: Boolean(payload.sshConfigPromptInitialized),
      seenKeys: new Set(payload.seenSystemSshHostKeys ?? [])
    };
  }

  async acknowledgeSystemSshHosts(configKeys: string[]): Promise<void> {
    this.requireUnlocked();
    const payload = this.requirePayload();
    payload.sshConfigPromptInitialized = true;
    const merged = new Set(payload.seenSystemSshHostKeys ?? []);
    for (const k of configKeys) {
      if (k) merged.add(k);
    }
    payload.seenSystemSshHostKeys = Array.from(merged);
    await this.savePayload();
  }

  getLlmProviderConfig(type: LlmProviderType): LlmProviderConfig {
    this.requireUnlocked();
    return this.requirePayload().llmProviders[type];
  }

  listPublicLlmProviders(): PublicLlmProviderConfig[] {
    if (!this.isUnlocked()) return [];
    const map = this.requirePayload().llmProviders;
    return (['deepseek', 'openai', 'anthropic'] as LlmProviderType[]).map((t) => {
      const p = map[t];
      return {
        type: p.type,
        enabled: p.enabled,
        hasApiKey: Boolean(p.apiKey),
        maskedApiKey: maskSecret(p.apiKey),
        baseUrl: p.baseUrl,
        selectedModel: p.selectedModel,
        discoveredModels: p.discoveredModels,
        lastProbedAt: p.lastProbedAt
      };
    });
  }

  async saveLlmProviderConfig(config: LlmProviderConfig): Promise<PublicLlmProviderConfig> {
    this.requireUnlocked();
    const payload = this.requirePayload();
    payload.llmProviders[config.type] = config;
    await this.savePayload();
    return this.listPublicLlmProviders().find((p) => p.type === config.type)!;
  }

  getActiveLlmProvider(): LlmProviderType {
    this.requireUnlocked();
    return this.requirePayload().activeLlmProvider;
  }

  async setActiveLlmProvider(type: LlmProviderType): Promise<LlmProviderType> {
    this.requireUnlocked();
    const payload = this.requirePayload();
    payload.activeLlmProvider = type;
    await this.savePayload();
    return type;
  }

  getAgentApiToken(): string {
    this.requireUnlocked();
    return this.requirePayload().agentApiToken;
  }

  async rotateAgentApiTokenAdmin(adminToken: string): Promise<string> {
    this.requireAdmin(adminToken);
    const payload = this.requirePayload();
    payload.agentApiToken = crypto.randomBytes(24).toString('hex');
    await this.savePayload();
    return payload.agentApiToken;
  }

  getSshProxyConfig(): {
    enabled: boolean;
    port: number;
    hostKeyPem: string;
    authorizedKeys: SshAuthorizedKeyEntry[];
  } {
    this.requireUnlocked();
    const p = this.requirePayload();
    return {
      enabled: p.sshProxyEnabled,
      port: p.sshProxyPort,
      hostKeyPem: p.sshProxyHostKeyPem,
      authorizedKeys: [...p.sshAuthorizedKeys]
    };
  }

  async updateSshProxySettings(enabled: boolean, port: number): Promise<void> {
    this.requireUnlocked();
    const p = this.requirePayload();
    p.sshProxyEnabled = enabled;
    p.sshProxyPort = Math.max(1024, Math.min(65535, Math.round(port)));
    await this.savePayload();
  }

  async addSshAuthorizedKey(entry: SshAuthorizedKeyEntry): Promise<SshAuthorizedKeyEntry[]> {
    this.requireUnlocked();
    const p = this.requirePayload();
    if (!p.sshAuthorizedKeys.some((k) => k.fingerprint === entry.fingerprint)) {
      p.sshAuthorizedKeys.push(entry);
      await this.savePayload();
    }
    return [...p.sshAuthorizedKeys];
  }

  async removeSshAuthorizedKey(id: string): Promise<SshAuthorizedKeyEntry[]> {
    this.requireUnlocked();
    const p = this.requirePayload();
    p.sshAuthorizedKeys = p.sshAuthorizedKeys.filter((k) => k.id !== id);
    await this.savePayload();
    return [...p.sshAuthorizedKeys];
  }

  private toPublicHost(h: SshHostConfig): PublicHostInfo {
    return {
      id: h.id,
      name: h.name,
      host: h.host,
      port: h.port,
      username: h.username,
      authMethod: h.authMethod,
      hasSudoPassword: Boolean(h.sudoPassword),
      detectedOs: h.detectedOs,
      detectedArch: h.detectedArch,
      osPrettyName: h.osPrettyName,
      cpuCores: h.cpuCores,
      totalRamMB: h.totalRamMB,
      gpuNames: h.gpuNames,
      btopInstalled: h.btopInstalled,
      smartIntercept: h.smartIntercept ?? true,
      autoConnect: h.autoConnect !== false,
      disconnectedReason: h.disconnectedReason,
      createdAt: h.createdAt
    };
  }

  private requireUnlocked(): void {
    if (!this.isUnlocked()) {
      throw new Error('Vault is locked (软件已锁定)');
    }
  }

  private requirePayload(): VaultPayloadData {
    this.requireUnlocked();
    return this.payload!;
  }

  private markUnlocked(): void {
    const now = Date.now();
    this.unlockedAt = now;
    this.lastActivityAt = now;
    this.startAutoLockWatcher();
    this.onLockChanged?.(this.getStatus());
  }

  private startAutoLockWatcher(): void {
    if (this.autoLockTimer) {
      clearInterval(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    const policy = this.vaultFile?.lockPolicy;
    if (!policy || policy.lockMode === 'on_close_only') return;

    const timeoutMs = policy.lockAfterMinutes * 60_000;
    this.autoLockTimer = setInterval(() => {
      if (!this.isUnlocked()) return;
      const refTime = policy.timerBasis === 'elapsed' ? this.unlockedAt : this.lastActivityAt;
      if (Date.now() - refTime >= timeoutMs) {
        this.lock();
      }
    }, 5_000);
    this.autoLockTimer.unref?.();
  }

  private async savePayload(): Promise<void> {
    if (!this.dek || !this.payload || !this.vaultFile) {
      throw new Error('Cannot save locked vault');
    }
    const machineKey = await this.machineKeys.getMachineBindingKey();
    this.vaultFile.payload = encryptVaultPayload(JSON.stringify(this.payload), this.dek, machineKey);
    await this.persistVaultFile();
  }

  private async persistVaultFile(): Promise<void> {
    if (!this.vaultFile) return;
    await fs.mkdir(path.dirname(this.vaultFilePath), { recursive: true });
    await fs.writeFile(this.vaultFilePath, JSON.stringify(this.vaultFile, null, 2), { mode: 0o600 });
  }
}
