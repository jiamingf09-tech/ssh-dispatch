import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Smartphone, LifeBuoy, Lock, Copy, Check } from 'lucide-react';
import type { Locale, LockPolicy, VaultStatus } from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';

interface LockScreenProps {
  vaultStatus: VaultStatus;
  locale: Locale;
  onLocaleChange: (loc: Locale) => void;
  onUnlocked: (status: VaultStatus) => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({
  vaultStatus,
  locale,
  onLocaleChange,
  onUnlocked
}) => {
  const t = UI_TEXT[locale];
  const [mode, setMode] = useState<'password' | 'totp' | 'recovery'>('password');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [lockMode, setLockMode] = useState<LockPolicy['lockMode']>('timed');
  const [lockMinutes, setLockMinutes] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issuedRecoveryKey, setIssuedRecoveryKey] = useState<string | null>(null);
  const [pendingStatus, setPendingStatus] = useState<VaultStatus | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [passkeyWaiting, setPasskeyWaiting] = useState(false);

  useEffect(() => {
    const unsub = window.sshDispatch.onPasskeyCeremonyDone((evt) => {
      if (evt.mode === 'authenticate') {
        setPasskeyWaiting(false);
      }
    });
    return () => unsub();
  }, []);

  const handleInit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 6) {
      setError(locale === 'zh' ? '主密码至少需要 6 位字符' : 'Password must be at least 6 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError(locale === 'zh' ? '两次输入的密码不一致' : 'Passwords do not match');
      return;
    }
    setBusy(true);
    try {
      const res = await window.sshDispatch.initVault(password, {
        lockMode,
        lockAfterMinutes: lockMinutes,
        timerBasis: 'idle'
      });
      setIssuedRecoveryKey(res.recoveryKey);
      setPendingStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      let status: VaultStatus;
      if (mode === 'password') {
        status = await window.sshDispatch.unlockWithPassword(password);
      } else if (mode === 'totp') {
        status = await window.sshDispatch.unlockWithTotp(totpCode);
      } else {
        status = await window.sshDispatch.unlockWithRecovery(recoveryKeyInput);
      }
      onUnlocked(status);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : locale === 'zh'
            ? '验证失败，请检查密钥'
            : 'Authentication failed'
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    setError(null);
    setPasskeyWaiting(true);
    try {
      await window.sshDispatch.startPasskeyUnlock('unlock');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPasskeyWaiting(false);
    }
  };

  if (issuedRecoveryKey && pendingStatus) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#090d16] p-6">
        <div className="w-full max-w-lg rounded-2xl border border-emerald-500/30 bg-[#111827] p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-400">
              <LifeBuoy className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">
                {locale === 'zh' ? '请立即保存恢复密钥 (仅显示一次)' : 'Save Your Recovery Key (Shown Once)'}
              </h2>
              <p className="text-xs text-slate-400">
                {locale === 'zh'
                  ? '当您忘记密码或更换 1Password Passkey 时，可使用此恢复密钥恢复本机保险箱。'
                  : 'Use this key to recover your machine-bound vault if you lose your password or Passkey.'}
              </p>
            </div>
          </div>

          <div className="my-5 rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-sm text-emerald-300 flex items-center justify-between gap-3">
            <span className="select-all break-all">{issuedRecoveryKey}</span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(issuedRecoveryKey);
                setCopiedRecovery(true);
              }}
              className="shrink-0 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              {copiedRecovery ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedRecovery ? (locale === 'zh' ? '已复制' : 'Copied') : locale === 'zh' ? '复制' : 'Copy'}
            </button>
          </div>

          <p className="text-xs text-amber-300/90 mb-5">
            {locale === 'zh'
              ? '提示：进入软件后，可在“设置 -> 安全保险箱”中绑定 1Password Passkey 及 6 位滚动验证码 (TOTP)。'
              : 'Tip: Once inside, open Settings -> Security Vault to bind 1Password Passkeys & 6-digit TOTP.'}
          </p>

          <button
            type="button"
            onClick={() => onUnlocked(pendingStatus)}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium text-sm cursor-pointer transition"
          >
            {locale === 'zh' ? '我已安全保存，进入 SSH-Dispatch' : 'I Have Saved It, Enter SSH-Dispatch'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090d16]">
      <div className="h-10 app-drag flex items-center justify-end px-4">
        <button
          type="button"
          onClick={() => onLocaleChange(locale === 'zh' ? 'en' : 'zh')}
          className="app-no-drag text-xs px-2.5 py-1 rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
        >
          {locale === 'zh' ? 'EN' : '中文'}
        </button>
      </div>

      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111827]/95 p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-400 border border-blue-500/20">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-white">
                {vaultStatus.initialized ? t.unlockTitle : t.setupTitle}
              </h1>
              <p className="text-xs text-slate-400">
                {locale === 'zh'
                  ? `硬件绑定节点: ${vaultStatus.machineIdShort} · 本地 AES-256-GCM 加密`
                  : `Machine-Bound ID: ${vaultStatus.machineIdShort} · Local AES-256-GCM`}
              </p>
            </div>
          </div>

          {!vaultStatus.initialized ? (
            <form onSubmit={handleInit} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-300 mb-1.5">{t.masterPassword}</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                  placeholder="••••••••"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1.5">{t.confirmPassword}</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                  placeholder="••••••••"
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  {locale === 'zh' ? '锁屏策略' : 'Auto-Lock Policy'}
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setLockMode('timed')}
                    className={`py-1.5 px-2 rounded-lg border cursor-pointer ${
                      lockMode === 'timed'
                        ? 'border-blue-500 bg-blue-500/15 text-blue-300'
                        : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {locale === 'zh' ? '定时自动锁定' : 'Timed Auto-Lock'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLockMode('on_close_only')}
                    className={`py-1.5 px-2 rounded-lg border cursor-pointer ${
                      lockMode === 'on_close_only'
                        ? 'border-blue-500 bg-blue-500/15 text-blue-300'
                        : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {locale === 'zh' ? '仅关闭重开需验证' : 'On Reopen Only'}
                  </button>
                </div>
                {lockMode === 'timed' && (
                  <div className="flex items-center gap-2 pt-1 text-xs text-slate-400">
                    <span>{locale === 'zh' ? '超时时间 (分钟):' : 'Minutes:'}</span>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={lockMinutes}
                      onChange={(e) => setLockMinutes(Number(e.target.value) || 30)}
                      className="w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                    />
                  </div>
                )}
              </div>

              {error && <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg p-2.5">{error}</div>}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium text-sm cursor-pointer transition"
              >
                {busy
                  ? locale === 'zh' ? '正在生成加密保险箱...' : 'Creating Vault...'
                  : locale === 'zh' ? '创建本机保险箱并生成恢复密钥' : 'Create Vault & Recovery Key'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => { setMode('password'); setError(null); }}
                  className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
                    mode === 'password' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {locale === 'zh' ? '密码' : 'Password'}
                </button>
                <button
                  type="button"
                  disabled={!vaultStatus.totpEnabled}
                  onClick={() => { setMode('totp'); setError(null); }}
                  className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer disabled:opacity-35 ${
                    mode === 'totp' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  TOTP
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('recovery'); setError(null); }}
                  className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer ${
                    mode === 'recovery' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <LifeBuoy className="w-3.5 h-3.5" />
                  {locale === 'zh' ? '恢复密钥' : 'Recovery'}
                </button>
              </div>

              <form onSubmit={handleUnlock} className="space-y-3">
                {mode === 'password' && (
                  <input
                    type="password"
                    autoComplete="off"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t.masterPassword}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                    autoFocus
                  />
                )}
                {mode === 'totp' && (
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={t.enterTotp}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-center tracking-[0.4em] font-mono text-base text-white focus:outline-none focus:border-blue-500"
                    autoFocus
                  />
                )}
                {mode === 'recovery' && (
                  <input
                    type="text"
                    value={recoveryKeyInput}
                    onChange={(e) => setRecoveryKeyInput(e.target.value)}
                    placeholder={t.enterRecovery}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 font-mono text-xs text-white focus:outline-none focus:border-blue-500"
                    autoFocus
                  />
                )}

                {error && (
                  <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg p-2.5">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium text-sm cursor-pointer transition"
                >
                  {busy ? (locale === 'zh' ? '验证中...' : 'Verifying...') : t.unlockBtn}
                </button>
              </form>

              {vaultStatus.passkeys.length > 0 && (
                <div className="pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={handlePasskeyUnlock}
                    className="w-full py-2.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer transition"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {passkeyWaiting
                      ? locale === 'zh'
                        ? '请在浏览器 1Password 完成 Passkey 验证...'
                        : 'Waiting for 1Password Passkey in browser...'
                      : `${t.unlockPasskey} (${vaultStatus.passkeys.length})`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
