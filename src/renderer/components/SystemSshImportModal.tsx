import React, { useState } from 'react';
import {
  X,
  FolderInput,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Key,
  Server,
  Eye,
  EyeOff,
  Copy
} from 'lucide-react';
import type {
  Locale,
  PublicHostInfo,
  SystemSshCheckResult,
  SystemSshHostCandidate
} from '../../shared/types';

interface SystemSshImportModalProps {
  locale: Locale;
  checkResult: SystemSshCheckResult;
  mode: 'first_time' | 'new_added' | 'manual';
  onClose: () => void;
  onHostsImported: (hosts: PublicHostInfo[]) => void;
}

interface ImportRowOutcome {
  ok: boolean;
  message: string;
}

interface PerHostImportCreds {
  sudoPassword: string;
  sshSecret: string;
  forcePasswordAuth: boolean;
  showSudo?: boolean;
}

const DEFAULT_CREDS: PerHostImportCreds = {
  sudoPassword: '',
  sshSecret: '',
  forcePasswordAuth: false,
  showSudo: false
};

export const SystemSshImportModal: React.FC<SystemSshImportModalProps> = ({
  locale,
  checkResult,
  mode,
  onClose,
  onHostsImported
}) => {
  const candidates = checkResult.candidates;

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [hostCreds, setHostCreds] = useState<Record<string, PerHostImportCreds>>({});
  const [mountedInSession, setMountedInSession] = useState<Set<string>>(() => new Set());
  const [importing, setImporting] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, ImportRowOutcome>>({});

  const getCreds = (key: string): PerHostImportCreds => hostCreds[key] ?? DEFAULT_CREDS;

  const updateCreds = (key: string, patch: Partial<PerHostImportCreds>) => {
    setHostCreds((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] ?? DEFAULT_CREDS),
        ...patch
      }
    }));
  };

  const copySudoToOtherSelected = (sourceKey: string) => {
    const sourceSudo = getCreds(sourceKey).sudoPassword;
    setHostCreds((prev) => {
      const next = { ...prev };
      for (const k of selectedKeys) {
        if (k !== sourceKey) {
          next[k] = {
            ...(next[k] ?? DEFAULT_CREDS),
            sudoPassword: sourceSudo
          };
        }
      }
      return next;
    });
  };

  const toggleKey = (key: string) => {
    if (importing) return;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const unmountedCandidates = candidates.filter(
    (c) => !c.alreadyMounted && !mountedInSession.has(c.configKey)
  );
  const allUnmountedSelected =
    unmountedCandidates.length > 0 &&
    unmountedCandidates.every((c) => selectedKeys.has(c.configKey));

  const toggleSelectAll = () => {
    if (importing) return;
    if (allUnmountedSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(unmountedCandidates.map((c) => c.configKey)));
    }
  };

  const acknowledgeAllAndClose = async () => {
    try {
      await window.sshDispatch.ackSystemSshHosts(candidates.map((c) => c.configKey));
    } finally {
      onClose();
    }
  };

  const handleImport = async () => {
    const targets = candidates.filter(
      (c) =>
        !c.alreadyMounted &&
        !mountedInSession.has(c.configKey) &&
        selectedKeys.has(c.configKey)
    );
    if (targets.length === 0) return;

    setImporting(true);
    const newlyMounted: PublicHostInfo[] = [];
    const succeededKeys: string[] = [];
    let allSucceeded = true;

    for (const candidate of targets) {
      const creds = getCreds(candidate.configKey);
      const useIdentity = Boolean(candidate.identityFile && !creds.forcePasswordAuth);

      try {
        const res = await window.sshDispatch.importSystemSshHost({
          candidate,
          authMethod: useIdentity ? 'identityFile' : 'password',
          password: useIdentity ? undefined : creds.sshSecret,
          passphrase: useIdentity && creds.sshSecret ? creds.sshSecret : undefined,
          sudoPassword: creds.sudoPassword
        });

        if (!res.probe.allowed) {
          allSucceeded = false;
          setOutcomes((prev) => ({
            ...prev,
            [candidate.configKey]: {
              ok: false,
              message:
                locale === 'zh'
                  ? res.probe.warningZh || `非 Linux 系统 (${res.probe.detectedOs})，已拒绝`
                  : res.probe.warningEn || `Non-Linux OS (${res.probe.detectedOs}) rejected`
            }
          }));
        } else if (res.sudoError) {
          allSucceeded = false;
          setOutcomes((prev) => ({
            ...prev,
            [candidate.configKey]: {
              ok: false,
              message:
                locale === 'zh'
                  ? `sudo 验证失败: ${res.sudoError}`
                  : `sudo check failed: ${res.sudoError}`
            }
          }));
        } else if (res.mounted && res.host) {
          newlyMounted.push(res.host);
          succeededKeys.push(candidate.configKey);
          setOutcomes((prev) => ({
            ...prev,
            [candidate.configKey]: {
              ok: true,
              message:
                locale === 'zh'
                  ? `已挂载 (${res.probe.osPrettyName || 'Linux'})`
                  : `Mounted (${res.probe.osPrettyName || 'Linux'})`
            }
          }));
        } else {
          allSucceeded = false;
        }
      } catch (err) {
        allSucceeded = false;
        setOutcomes((prev) => ({
          ...prev,
          [candidate.configKey]: {
            ok: false,
            message: err instanceof Error ? err.message : String(err)
          }
        }));
      }
    }

    if (succeededKeys.length > 0) {
      setMountedInSession((prev) => {
        const next = new Set(prev);
        for (const k of succeededKeys) next.add(k);
        return next;
      });
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const k of succeededKeys) next.delete(k);
        return next;
      });
    }

    await window.sshDispatch.ackSystemSshHosts(candidates.map((c) => c.configKey));
    if (newlyMounted.length > 0) {
      onHostsImported(newlyMounted);
    }
    setImporting(false);

    if (allSucceeded) {
      setTimeout(() => {
        onClose();
      }, 500);
    }
  };

  const title =
    mode === 'first_time'
      ? locale === 'zh'
        ? '检测到系统 SSH 配置中的服务器，是否直接导入？'
        : 'Servers Found in System SSH Config — Import Now?'
      : mode === 'new_added'
        ? locale === 'zh'
          ? '检测到系统 SSH 配置新增了服务器'
          : 'New Servers Detected in System SSH Config'
        : locale === 'zh'
          ? '系统 SSH 配置 (~/.ssh/config) 可导入列表'
          : 'System SSH Config (~/.ssh/config) Hosts';

  const unmountedCount = unmountedCandidates.length;

  return (
    <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-[#111827] shadow-2xl overflow-hidden flex flex-col max-h-[86vh]">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <FolderInput className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">{title}</h2>
              <p className="text-[11px] text-slate-400">
                {locale === 'zh'
                  ? '勾选需要导入的服务器后，可分别为每台服务器独立填写对应的 sudo 密码及 SSH 认证密码。'
                  : 'Check servers to import and enter independent sudo & SSH credentials for each selected host.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void acknowledgeAllAndClose()}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 overflow-y-auto flex-1">
          {unmountedCount > 0 && (
            <div className="flex items-center justify-between text-xs pb-1">
              <span className="text-slate-400">
                {locale === 'zh'
                  ? `共发现 ${candidates.length} 台配置主机（${unmountedCount} 台待挂载）`
                  : `${candidates.length} configured hosts (${unmountedCount} available)`}
              </span>
              <button
                type="button"
                disabled={importing}
                onClick={toggleSelectAll}
                className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
              >
                {allUnmountedSelected
                  ? locale === 'zh' ? '清空选择' : 'Clear Selection'
                  : locale === 'zh' ? '全选未挂载' : 'Select All Unmounted'}
              </button>
            </div>
          )}

          {candidates.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              {locale === 'zh'
                ? '未在 ~/.ssh/config 中发现可导入的服务器条目。'
                : 'No host entries found in ~/.ssh/config.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {candidates.map((c: SystemSshHostCandidate) => {
                const outcome = outcomes[c.configKey];
                const isMounted = c.alreadyMounted || mountedInSession.has(c.configKey);
                const checked = !isMounted && selectedKeys.has(c.configKey);
                const creds = getCreds(c.configKey);
                const useIdentity = Boolean(c.identityFile && !creds.forcePasswordAuth);

                return (
                  <div
                    key={c.configKey}
                    className={`rounded-xl border p-3 text-xs transition ${
                      isMounted
                        ? 'border-slate-800/70 bg-slate-950/40 opacity-65'
                        : checked
                          ? 'border-blue-500/50 bg-blue-500/5'
                          : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                    }`}
                  >
                    {/* Header row toggles selection */}
                    <div
                      onClick={() => {
                        if (!isMounted) toggleKey(c.configKey);
                      }}
                      className={`flex items-start gap-2.5 min-w-0 ${
                        isMounted ? 'cursor-default' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={isMounted || importing}
                        checked={checked}
                        onChange={() => toggleKey(c.configKey)}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-0.5 cursor-pointer"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Server className="w-3.5 h-3.5 text-slate-400" />
                          <span className="font-semibold text-white">{c.alias}</span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {c.username}@{c.host}:{c.port}
                          </span>
                          {c.isNew && !isMounted && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
                              {locale === 'zh' ? '新增' : 'NEW'}
                            </span>
                          )}
                          {isMounted && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                              {locale === 'zh' ? '已挂载' : 'Mounted'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-400">
                          {c.identityFile ? (
                            <span className="flex items-center gap-1 text-sky-300">
                              <Key className="w-3 h-3" />
                              {c.identityFile}
                            </span>
                          ) : (
                            <span className="text-amber-300/80">
                              {locale === 'zh'
                                ? '未指定私钥，勾选后输入 SSH 登录密码'
                                : 'No IdentityFile; enter SSH password when selected'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Per-host independent credential inputs when checked */}
                    {checked && (
                      <div className="mt-3 pt-3 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="text-[11px] text-amber-300 font-medium truncate">
                              {locale === 'zh'
                                ? `[${c.alias}] sudo 密码 (免密可留空)`
                                : `[${c.alias}] sudo password (optional)`}
                            </label>
                            {selectedKeys.size >= 2 && (
                              <button
                                type="button"
                                disabled={importing}
                                onClick={() => copySudoToOtherSelected(c.configKey)}
                                className="shrink-0 text-[10px] text-slate-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
                                title={
                                  locale === 'zh'
                                    ? '将此 sudo 密码填充到其他已选主机'
                                    : 'Copy this sudo password to other selected hosts'
                                }
                              >
                                <Copy className="w-2.5 h-2.5" />
                                <span>{locale === 'zh' ? '复制到其他已选' : 'Copy to others'}</span>
                              </button>
                            )}
                          </div>
                          <div className="relative flex items-center">
                            <input
                              type={creds.showSudo ? 'text' : 'password'}
                              autoComplete="off"
                              disabled={importing}
                              value={creds.sudoPassword}
                              onChange={(e) =>
                                updateCreds(c.configKey, { sudoPassword: e.target.value })
                              }
                              placeholder={
                                locale === 'zh'
                                  ? `${c.alias} 的 sudo 密码`
                                  : `${c.alias} sudo password`
                              }
                              className="w-full rounded-lg bg-slate-950 border border-slate-700 pl-2.5 pr-8 py-1.5 text-xs text-white focus:outline-none focus:border-amber-500"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                updateCreds(c.configKey, { showSudo: !creds.showSudo })
                              }
                              className="absolute right-2 text-slate-400 hover:text-slate-200 cursor-pointer"
                              tabIndex={-1}
                            >
                              {creds.showSudo ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="text-[11px] text-slate-300 font-medium truncate">
                              {useIdentity
                                ? locale === 'zh'
                                  ? `[${c.alias}] 私钥口令 (无口令可留空)`
                                  : `[${c.alias}] Key passphrase (optional)`
                                : locale === 'zh'
                                  ? `[${c.alias}] SSH 登录密码`
                                  : `[${c.alias}] SSH password`}
                            </label>
                            {c.identityFile && (
                              <button
                                type="button"
                                disabled={importing}
                                onClick={() =>
                                  updateCreds(c.configKey, {
                                    forcePasswordAuth: !creds.forcePasswordAuth,
                                    sshSecret: ''
                                  })
                                }
                                className="shrink-0 text-[10px] text-sky-400 hover:text-sky-300 cursor-pointer"
                              >
                                {useIdentity
                                  ? locale === 'zh' ? '改用密码登录' : 'Use password'
                                  : locale === 'zh' ? '改用私钥' : 'Use key'}
                              </button>
                            )}
                          </div>
                          <input
                            type="password"
                            autoComplete="off"
                            disabled={importing}
                            value={creds.sshSecret}
                            onChange={(e) =>
                              updateCreds(c.configKey, { sshSecret: e.target.value })
                            }
                            placeholder={
                              useIdentity
                                ? locale === 'zh' ? '私钥密码短语 (可选)' : 'Key passphrase (optional)'
                                : locale === 'zh' ? `${c.alias} 的 SSH 密码` : `${c.alias} SSH password`
                            }
                            className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>
                    )}

                    {outcome && (
                      <div
                        className={`mt-2 pl-6 flex items-start gap-1.5 text-[11px] ${
                          outcome.ok ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {outcome.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        ) : (
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        )}
                        <span>{outcome.message}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-[#0d1320]">
          <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-slate-500" />
            {locale === 'zh'
              ? '关闭后仅在 ~/.ssh/config 新增服务器时再次提醒'
              : 'Dismissing suppresses reminders until new hosts are added'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importing}
              onClick={() => void acknowledgeAllAndClose()}
              className="px-3.5 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              {mode === 'manual'
                ? locale === 'zh' ? '关闭' : 'Close'
                : locale === 'zh' ? '暂不导入' : 'Dismiss'}
            </button>
            {unmountedCount > 0 && (
              <button
                type="button"
                disabled={importing || selectedKeys.size === 0}
                onClick={() => void handleImport()}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
              >
                {importing
                  ? locale === 'zh' ? '正在探测 Linux 并导入...' : 'Probing & Importing...'
                  : locale === 'zh'
                    ? `导入选中 (${selectedKeys.size})`
                    : `Import Selected (${selectedKeys.size})`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
