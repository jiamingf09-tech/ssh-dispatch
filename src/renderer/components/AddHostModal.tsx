import React, { useEffect, useState } from 'react';
import { X, AlertTriangle, CheckCircle2, Terminal, ShieldAlert, FolderInput } from 'lucide-react';
import type { Locale, OsProbeResult, PublicHostInfo, SystemSshCheckResult } from '../../shared/types';

interface AddHostModalProps {
  locale: Locale;
  onClose: () => void;
  onHostMounted: (host: PublicHostInfo) => void;
  onOpenSystemSshImport: (result: SystemSshCheckResult, mode: 'first_time' | 'new_added' | 'manual') => void;
}

export const AddHostModal: React.FC<AddHostModalProps> = ({
  locale,
  onClose,
  onHostMounted,
  onOpenSystemSshImport
}) => {
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState('root');
  const [authMethod, setAuthMethod] = useState<'password' | 'privateKey'>('password');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [sameAsSshPassword, setSameAsSshPassword] = useState(true);
  const [sudoPassword, setSudoPassword] = useState('');

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<OsProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sysCheck, setSysCheck] = useState<SystemSshCheckResult | null>(null);

  useEffect(() => {
    void window.sshDispatch.checkSystemSshConfig().then((res) => {
      setSysCheck(res);
      if (res.shouldAutoPrompt && res.promptReason !== 'none') {
        onOpenSystemSshImport(res, res.promptReason);
      }
    });
  }, []);

  const unmountedSysCount = sysCheck?.candidates.filter((c) => !c.alreadyMounted).length ?? 0;

  const effectiveSudo =
    authMethod === 'password' && sameAsSshPassword ? password : sudoPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setProbeResult(null);
    setProbing(true);

    try {
      const res = await window.sshDispatch.addHost({
        name: name.trim() || `${username}@${host}`,
        host: host.trim(),
        port,
        username: username.trim(),
        authMethod,
        password: authMethod === 'password' ? password : undefined,
        privateKey: authMethod === 'privateKey' ? privateKey : undefined,
        passphrase: authMethod === 'privateKey' && passphrase ? passphrase : undefined,
        sudoPassword: effectiveSudo
      });

      setProbeResult(res.probe);
      if (!res.probe.allowed) {
        setError(
          locale === 'zh'
            ? res.probe.warningZh || '非 Linux 系统，禁止挂入软件'
            : res.probe.warningEn || 'Non-Linux OS rejected'
        );
        return;
      }

      if (res.sudoError) {
        setError(
          locale === 'zh'
            ? `Linux 验证通过，但超级管理员 (sudo) 密码验证失败: ${res.sudoError}`
            : `Linux verified, but sudo password verification failed: ${res.sudoError}`
        );
        return;
      }

      if (res.mounted && res.host) {
        onHostMounted(res.host);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-[#111827] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Terminal className="w-5 h-5 text-blue-400" />
            <h2 className="text-base font-semibold text-white">
              {locale === 'zh' ? '挂载 Linux SSH 服务器' : 'Mount Linux SSH Server'}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (sysCheck) {
                  onOpenSystemSshImport(sysCheck, 'manual');
                } else {
                  void window.sshDispatch.checkSystemSshConfig().then((res) => {
                    onOpenSystemSshImport(res, 'manual');
                  });
                }
              }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-sky-300 flex items-center gap-1.5 cursor-pointer"
            >
              <FolderInput className="w-3.5 h-3.5" />
              <span>
                {locale === 'zh'
                  ? `查看系统 SSH 可导入 (${unmountedSysCount})`
                  : `System SSH Hosts (${unmountedSysCount})`}
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-xs text-slate-400 mb-1">
                {locale === 'zh' ? '主机地址 / IP' : 'Host / IP'}
              </label>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="10.0.0.12"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {locale === 'zh' ? '端口' : 'Port'}
              </label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value) || 22)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {locale === 'zh' ? '节点名称 (用于调度与代理)' : 'Node Alias'}
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="gpu-node-01"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {locale === 'zh' ? 'SSH 用户名' : 'SSH Username'}
              </label>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => setAuthMethod('password')}
              className={`py-2 rounded-xl border cursor-pointer ${
                authMethod === 'password'
                  ? 'border-blue-500 bg-blue-500/15 text-blue-300 font-medium'
                  : 'border-slate-700 text-slate-400'
              }`}
            >
              {locale === 'zh' ? 'SSH 密码认证' : 'Password Auth'}
            </button>
            <button
              type="button"
              onClick={() => setAuthMethod('privateKey')}
              className={`py-2 rounded-xl border cursor-pointer ${
                authMethod === 'privateKey'
                  ? 'border-blue-500 bg-blue-500/15 text-blue-300 font-medium'
                  : 'border-slate-700 text-slate-400'
              }`}
            >
              {locale === 'zh' ? 'SSH 私钥认证' : 'Private Key Auth'}
            </button>
          </div>

          {authMethod === 'password' ? (
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {locale === 'zh' ? 'SSH 登录密码' : 'SSH Password'}
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  {locale === 'zh' ? 'SSH 私钥 (PEM / OpenSSH)' : 'SSH Private Key'}
                </label>
                <textarea
                  rows={4}
                  required
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={locale === 'zh' ? '私钥密码短语 (可选)' : 'Key Passphrase (optional)'}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            </div>
          )}

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-amber-300">
                {locale === 'zh'
                  ? '超级管理员 (sudo) 密码 — 用于离线安装 btop 监控并加密存入本机保险箱'
                  : 'Superuser (sudo) Password — Encrypted locally for offline btop install'}
              </span>
            </div>
            {authMethod === 'password' && (
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sameAsSshPassword}
                  onChange={(e) => setSameAsSshPassword(e.target.checked)}
                />
                <span>
                  {locale === 'zh' ? '与上方 SSH 登录密码相同' : 'Same as SSH login password'}
                </span>
              </label>
            )}
            {(authMethod === 'privateKey' || !sameAsSshPassword) && (
              <input
                type="password"
                value={sudoPassword}
                onChange={(e) => setSudoPassword(e.target.value)}
                placeholder={
                  locale === 'zh'
                    ? '输入 sudo 密码 (若已配置免密 sudo 可留空)'
                    : 'Enter sudo password (leave empty if passwordless sudo)'
                }
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white"
              />
            )}
          </div>

          {probeResult && !probeResult.allowed && (
            <div className="rounded-xl border border-rose-500/50 bg-rose-500/10 p-3.5 text-xs text-rose-200 flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-rose-300">
                  {locale === 'zh' ? '非 Linux 系统警告 — 已拒绝挂载' : 'Non-Linux OS Warning — Refused'}
                </div>
                <p>{probeResult.warningZh}</p>
                <p className="text-rose-300/80">{probeResult.warningEn}</p>
              </div>
            </div>
          )}

          {probeResult && probeResult.allowed && !error && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Linux Verified: {probeResult.osPrettyName} ({probeResult.detectedArch}, {probeResult.cpuCores}C, {probeResult.totalRamMB}MB RAM)
              </span>
            </div>
          )}

          {error && probeResult?.allowed !== false && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              {locale === 'zh' ? '取消' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={probing}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
            >
              {probing
                ? locale === 'zh'
                  ? '正在探测 Linux 系统与验证 sudo...'
                  : 'Probing Linux & Verifying sudo...'
                : locale === 'zh'
                  ? '检测系统并挂载'
                  : 'Probe & Mount'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
