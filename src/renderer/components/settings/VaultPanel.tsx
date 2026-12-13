import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  KeyRound,
  Eye,
  EyeOff,
  Copy,
  Check,
  Plus,
  RefreshCw,
  Trash2,
  Smartphone,
  LifeBuoy,
  Lock
} from 'lucide-react';
import type { Locale, PublicHostInfo, VaultStatus } from '../../../shared/types';

interface VaultPanelProps {
  locale: Locale;
  vaultStatus: VaultStatus;
  hosts: PublicHostInfo[];
  onVaultUpdated: (status: VaultStatus) => void;
}

export const VaultPanel: React.FC<VaultPanelProps> = ({
  locale,
  vaultStatus,
  hosts,
  onVaultUpdated
}) => {
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authMethod, setAuthMethod] = useState<'password' | 'totp' | 'recovery'>('password');
  const [authSecret, setAuthSecret] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Host sudo passwords
  const [revealedSudos, setRevealedSudos] = useState<Record<string, string>>({});
  const [editingSudos, setEditingSudos] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Master password reset
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Passkey add/replace
  const [passkeyLabel, setPasskeyLabel] = useState('1Password MacBook');

  // TOTP setup
  const [totpBundle, setTotpBundle] = useState<{
    secretBase32: string;
    otpauthUri: string;
    qrDataUrl: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');

  // Regenerated recovery key
  const [newRecoveryKey, setNewRecoveryKey] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const unsubToken = window.sshDispatch.onAdminToken((token) => {
      setAdminToken(token);
      setAuthError(null);
      setNotice(null);
    });
    const unsubCeremony = window.sshDispatch.onPasskeyCeremonyDone((evt) => {
      if (evt.mode === 'authenticate') {
        setNotice(null);
      } else if (evt.mode === 'register') {
        setNotice(
          locale === 'zh'
            ? '✅ 1Password Passkey 已成功绑定并加密保存'
            : '✅ 1Password Passkey saved into encrypted Vault'
        );
        setTimeout(() => setNotice(null), 3500);
      }
    });
    return () => {
      unsubToken();
      unsubCeremony();
    };
  }, [locale]);

  const handleOpenAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setBusy(true);
    try {
      const res = await window.sshDispatch.openVaultAdmin({
        method: authMethod,
        secret: authSecret
      });
      setAdminToken(res.adminToken);
      setAuthSecret('');
      onVaultUpdated(res.status);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePasskeyAdminAuth = async () => {
    setAuthError(null);
    try {
      await window.sshDispatch.startPasskeyUnlock('admin');
      setNotice(
        locale === 'zh'
          ? '请在浏览器 1Password 完成 Passkey 验证...'
          : 'Complete 1Password Passkey check in your browser...'
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleRevealSudo = async (hostId: string) => {
    if (!adminToken) return;
    if (revealedSudos[hostId] !== undefined) {
      const next = { ...revealedSudos };
      delete next[hostId];
      setRevealedSudos(next);
      return;
    }
    const pwd = await window.sshDispatch.getHostSudoPassword(hostId, adminToken);
    setRevealedSudos((prev) => ({ ...prev, [hostId]: pwd }));
    setEditingSudos((prev) => ({ ...prev, [hostId]: pwd }));
  };

  const saveSudoPassword = async (hostId: string) => {
    if (!adminToken) return;
    const val = editingSudos[hostId] ?? '';
    await window.sshDispatch.updateHostSudoPassword(hostId, val, adminToken);
    setRevealedSudos((prev) => ({ ...prev, [hostId]: val }));
    setNotice(locale === 'zh' ? 'sudo 密码已加密更新' : 'sudo password updated');
  };

  const handleResetMasterPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    if (newPassword.length < 6 || newPassword !== confirmNewPassword) {
      setNotice(
        locale === 'zh'
          ? '新密码至少 6 位且两次必须一致'
          : 'Password must be >= 6 chars and match'
      );
      return;
    }
    const st = await window.sshDispatch.resetMasterPassword(newPassword, adminToken);
    onVaultUpdated(st);
    setNewPassword('');
    setConfirmNewPassword('');
    setNotice(locale === 'zh' ? '主密码已重置' : 'Master password updated');
  };

  const handleAddPasskey = async () => {
    if (!adminToken) return;
    await window.sshDispatch.addPasskey(passkeyLabel, adminToken);
    setNotice(
      locale === 'zh'
        ? '已打开浏览器绑定页面，请在 1Password 中保存 Passkey'
        : 'Browser opened — save the Passkey in 1Password'
    );
  };

  const handleReplacePasskey = async (passkeyId: string) => {
    if (!adminToken) return;
    await window.sshDispatch.replacePasskey(passkeyId, `${passkeyLabel} (Replaced)`, adminToken);
    setNotice(
      locale === 'zh'
        ? '请在浏览器中保存替换后的 1Password Passkey'
        : 'Save replacement Passkey in browser 1Password'
    );
  };

  const handleRemovePasskey = async (passkeyId: string) => {
    if (!adminToken) return;
    const st = await window.sshDispatch.removePasskey(passkeyId, adminToken);
    onVaultUpdated(st);
  };

  const handleStartTotp = async () => {
    if (!adminToken) return;
    const bundle = await window.sshDispatch.setupTotp(adminToken);
    setTotpBundle(bundle);
  };

  const handleVerifyEnableTotp = async () => {
    if (!adminToken) return;
    try {
      const st = await window.sshDispatch.enableTotp(totpVerifyCode, adminToken);
      onVaultUpdated(st);
      setTotpBundle(null);
      setTotpVerifyCode('');
      setNotice(locale === 'zh' ? '6 位滚动验证码 (TOTP) 已启用' : '6-digit TOTP enabled');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDisableTotp = async () => {
    if (!adminToken) return;
    const st = await window.sshDispatch.disableTotp(adminToken);
    onVaultUpdated(st);
    setTotpBundle(null);
  };

  const handleRegenerateRecovery = async () => {
    if (!adminToken) return;
    const res = await window.sshDispatch.regenerateRecoveryKey(adminToken);
    setNewRecoveryKey(res.recoveryKey);
    onVaultUpdated(res.status);
  };

  if (!adminToken || !vaultStatus.vaultAdminUnlocked) {
    return (
      <div className="max-w-md mx-auto py-8 space-y-5">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/20">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">
              {locale === 'zh' ? '安全保险箱二次身份验证' : 'Security Vault Re-Authentication'}
            </h3>
            <p className="text-xs text-slate-400">
              {locale === 'zh'
                ? '查看或修改 sudo 密码、Passkey、TOTP、恢复密钥前需要重新验证主密钥。'
                : 'Re-authenticate before viewing/editing sudo secrets, Passkeys, TOTP, or Recovery Key.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setAuthMethod('password')}
            className={`py-1.5 rounded-lg cursor-pointer ${
              authMethod === 'password' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400'
            }`}
          >
            {locale === 'zh' ? '主密码' : 'Password'}
          </button>
          <button
            type="button"
            disabled={!vaultStatus.totpEnabled}
            onClick={() => setAuthMethod('totp')}
            className={`py-1.5 rounded-lg cursor-pointer disabled:opacity-35 ${
              authMethod === 'totp' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400'
            }`}
          >
            TOTP
          </button>
          <button
            type="button"
            onClick={() => setAuthMethod('recovery')}
            className={`py-1.5 rounded-lg cursor-pointer ${
              authMethod === 'recovery' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400'
            }`}
          >
            {locale === 'zh' ? '恢复密钥' : 'Recovery'}
          </button>
        </div>

        <form onSubmit={handleOpenAdmin} className="space-y-3">
          <input
            type={authMethod === 'password' ? 'password' : 'text'}
            value={authSecret}
            onChange={(e) => setAuthSecret(e.target.value)}
            placeholder={
              authMethod === 'password'
                ? locale === 'zh' ? '输入主密码' : 'Master password'
                : authMethod === 'totp'
                  ? '6-digit TOTP'
                  : 'SSHD-XXXX-...'
            }
            className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white"
            autoFocus
          />
          {authError && (
            <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg p-2.5">
              {authError}
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
          >
            {locale === 'zh' ? '解锁保险箱' : 'Unlock Vault'}
          </button>
        </form>

        {vaultStatus.passkeys.length > 0 && (
          <button
            type="button"
            onClick={handlePasskeyAdminAuth}
            className="w-full py-2.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>
              {locale === 'zh' ? '使用 1Password Passkey 验证保险箱' : 'Verify with 1Password Passkey'}
            </span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {notice && (
        <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 px-3.5 py-2 text-xs text-blue-200 flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-blue-400 cursor-pointer">
            ✕
          </button>
        </div>
      )}

      {/* 1. Host Sudo Passwords */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <h3 className="text-xs font-semibold text-slate-200">
          {locale === 'zh' ? '服务器超级管理员 (sudo) 密码保险库' : 'Server Superuser (sudo) Vault'}
        </h3>
        {hosts.length === 0 ? (
          <p className="text-xs text-slate-500">
            {locale === 'zh' ? '暂无挂载服务器' : 'No mounted servers'}
          </p>
        ) : (
          <div className="space-y-2">
            {hosts.map((h) => {
              const revealed = revealedSudos[h.id];
              return (
                <div
                  key={h.id}
                  className="rounded-lg border border-slate-800 bg-[#111827] p-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{h.name}</div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {h.username}@{h.host}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {revealed !== undefined ? (
                      <>
                        <input
                          type="text"
                          value={editingSudos[h.id] ?? ''}
                          onChange={(e) =>
                            setEditingSudos((prev) => ({ ...prev, [h.id]: e.target.value }))
                          }
                          className="w-36 rounded bg-slate-950 border border-slate-700 px-2 py-1 font-mono text-xs text-emerald-300"
                        />
                        <button
                          type="button"
                          onClick={() => void saveSudoPassword(h.id)}
                          className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] cursor-pointer"
                        >
                          {locale === 'zh' ? '保存' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(revealed);
                            setCopiedId(h.id);
                          }}
                          className="p-1.5 rounded bg-slate-800 text-slate-300 cursor-pointer"
                        >
                          {copiedId === h.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void toggleRevealSudo(h.id)}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1 cursor-pointer"
                    >
                      {revealed !== undefined ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{revealed !== undefined ? (locale === 'zh' ? '隐藏' : 'Hide') : (locale === 'zh' ? '查看/修改' : 'View/Edit')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. 1Password Passkeys */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-400" />
            <h3 className="text-xs font-semibold text-slate-200">
              {locale === 'zh' ? '1Password Passkey 通行密钥管理' : '1Password Passkeys'}
            </h3>
          </div>
        </div>
        <div className="flex gap-2">
          <input
            value={passkeyLabel}
            onChange={(e) => setPasskeyLabel(e.target.value)}
            placeholder="Passkey Label (e.g. 1Password Work)"
            className="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs text-white"
          />
          <button
            type="button"
            onClick={() => void handleAddPasskey()}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{locale === 'zh' ? '添加 Passkey' : 'Add Passkey'}</span>
          </button>
        </div>
        <div className="space-y-1.5">
          {vaultStatus.passkeys.map((pk) => (
            <div
              key={pk.id}
              className="rounded-lg border border-slate-800 bg-[#111827] px-3 py-2 flex items-center justify-between text-xs"
            >
              <div>
                <span className="text-white font-medium">{pk.label}</span>
                <span className="ml-2 text-[11px] text-slate-500">
                  {new Date(pk.createdAt).toLocaleDateString()}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleReplacePasskey(pk.id)}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{locale === 'zh' ? '更换' : 'Replace'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemovePasskey(pk.id)}
                  className="p-1 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. 6-Digit Rolling TOTP */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-emerald-400" />
            <h3 className="text-xs font-semibold text-slate-200">
              {locale === 'zh' ? '6 位滚动验证码 (1Password TOTP)' : '6-Digit Rolling TOTP (1Password)'}
            </h3>
          </div>
          {vaultStatus.totpEnabled ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleStartTotp()}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                {locale === 'zh' ? '重新绑定' : 'Rebind'}
              </button>
              <button
                type="button"
                onClick={() => void handleDisableTotp()}
                className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-xs text-rose-300 cursor-pointer"
              >
                {locale === 'zh' ? '停用' : 'Disable'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartTotp()}
              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs text-white cursor-pointer"
            >
              {locale === 'zh' ? '添加 6 位验证码' : 'Setup 6-Digit TOTP'}
            </button>
          )}
        </div>

        {totpBundle && (
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3 flex flex-col sm:flex-row gap-4 items-center">
            <img src={totpBundle.qrDataUrl} alt="TOTP QR" className="w-32 h-32 rounded-lg bg-white p-1" />
            <div className="flex-1 space-y-2 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono text-[11px] text-slate-300 break-all">
                  Secret: {totpBundle.secretBase32}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(totpBundle.secretBase32);
                    setNotice(
                      locale === 'zh'
                        ? '已复制 TOTP 密钥，可在 1Password 中粘贴添加一次性密码'
                        : 'TOTP secret copied for 1Password'
                    );
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
                >
                  {locale === 'zh' ? '复制密钥' : 'Copy Secret'}
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  void window.sshDispatch.openTotpIn1Password(totpBundle.otpauthUri).catch((err) => {
                    setNotice(err instanceof Error ? err.message : String(err));
                  });
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-300 hover:bg-blue-600/30 cursor-pointer"
              >
                {locale === 'zh' ? '直接打开 1Password 导入 (otpauth://)' : 'Open Directly in 1Password (otpauth://)'}
              </button>
              <div className="flex gap-2 pt-1">
                <input
                  autoComplete="off"
                  inputMode="numeric"
                  value={totpVerifyCode}
                  onChange={(e) => setTotpVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit code"
                  className="w-32 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono text-white"
                />
                <button
                  type="button"
                  onClick={() => void handleVerifyEnableTotp()}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  {locale === 'zh' ? '验证并启用' : 'Verify & Enable'}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 4. Reset Master Password & Recovery Key */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <form
          onSubmit={handleResetMasterPassword}
          className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <KeyRound className="w-4 h-4 text-blue-400" />
            <span>{locale === 'zh' ? '重置主密码' : 'Reset Master Password'}</span>
          </div>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={locale === 'zh' ? '新主密码 (至少 6 位)' : 'New master password'}
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs text-white"
          />
          <input
            type="password"
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
            placeholder={locale === 'zh' ? '确认新主密码' : 'Confirm new password'}
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs text-white"
          />
          <button
            type="submit"
            className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs text-white cursor-pointer"
          >
            {locale === 'zh' ? '更新主密码' : 'Update Password'}
          </button>
        </form>

        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5 flex flex-col justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <LifeBuoy className="w-4 h-4 text-amber-400" />
              <span>{locale === 'zh' ? '重置恢复密钥' : 'Reset Recovery Key'}</span>
            </div>
            <p className="text-[11px] text-slate-400">
              {locale === 'zh'
                ? '生成新的恢复密钥后，旧恢复密钥将立即失效。'
                : 'Generating a new recovery key invalidates the previous one immediately.'}
            </p>
            {newRecoveryKey && (
              <div className="rounded-lg bg-slate-900 border border-emerald-500/40 p-2 font-mono text-[11px] text-emerald-300 select-all break-all">
                {newRecoveryKey}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleRegenerateRecovery()}
            className="w-full py-1.5 rounded-lg bg-amber-600/20 border border-amber-500/40 hover:bg-amber-600/30 text-xs text-amber-300 cursor-pointer"
          >
            {locale === 'zh' ? '生成新恢复密钥' : 'Regenerate Recovery Key'}
          </button>
        </div>
      </div>
    </div>
  );
};
