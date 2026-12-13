import React, { useState } from 'react';
import { X, Lock, Shield, Bot, Network } from 'lucide-react';
import type {
  LlmProviderType,
  Locale,
  LockPolicy,
  PublicHostInfo,
  VaultStatus
} from '../../../shared/types';
import { VaultPanel } from './VaultPanel';
import { AiProvidersPanel } from './AiProvidersPanel';
import { AgentInterfacesPanel } from './AgentInterfacesPanel';

interface SettingsModalProps {
  locale: Locale;
  vaultStatus: VaultStatus;
  hosts: PublicHostInfo[];
  activeLlmProvider: LlmProviderType;
  onActiveLlmProviderChanged: (type: LlmProviderType) => void;
  onVaultUpdated: (status: VaultStatus) => void;
  onClose: () => void;
}

type TabKey = 'policy' | 'vault' | 'ai' | 'interfaces';

export const SettingsModal: React.FC<SettingsModalProps> = ({
  locale,
  vaultStatus,
  hosts,
  activeLlmProvider,
  onActiveLlmProviderChanged,
  onVaultUpdated,
  onClose
}) => {
  const [tab, setTab] = useState<TabKey>('vault');
  const [policy, setPolicy] = useState<LockPolicy>(vaultStatus.lockPolicy);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleClose = () => {
    void window.sshDispatch.closeVaultAdmin().then((st) => onVaultUpdated(st));
    onClose();
  };

  const handleSavePolicy = async () => {
    const st = await window.sshDispatch.setLockPolicy(policy);
    onVaultUpdated(st);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const tabs: Array<{ id: TabKey; labelZh: string; labelEn: string; icon: React.ReactNode }> = [
    { id: 'vault', labelZh: '安全保险箱', labelEn: 'Security Vault', icon: <Shield className="w-4 h-4" /> },
    { id: 'policy', labelZh: '锁屏策略', labelEn: 'Lock Policy', icon: <Lock className="w-4 h-4" /> },
    { id: 'ai', labelZh: 'Pi Agent 与模型', labelEn: 'Pi Agent & Models', icon: <Bot className="w-4 h-4" /> },
    { id: 'interfaces', labelZh: '外部 Agent 接口', labelEn: 'Agent Interfaces', icon: <Network className="w-4 h-4" /> }
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-4xl h-[84vh] rounded-2xl border border-slate-800 bg-[#0d1320] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between shrink-0">
          <h2 className="text-sm font-semibold text-white">
            {locale === 'zh' ? 'SSH-Dispatch 设置中心' : 'SSH-Dispatch Settings'}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* Sidebar Tabs */}
          <nav className="w-52 border-r border-slate-800 bg-[#0a0f1a] p-3 space-y-1 shrink-0">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`w-full px-3 py-2 rounded-xl text-xs flex items-center gap-2.5 cursor-pointer transition ${
                  tab === item.id
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/30 font-medium'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                {item.icon}
                <span>{locale === 'zh' ? item.labelZh : item.labelEn}</span>
              </button>
            ))}
          </nav>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-5">
            {tab === 'policy' && (
              <div className="max-w-lg space-y-4 text-xs">
                <h3 className="text-sm font-semibold text-white">
                  {locale === 'zh' ? '自动锁定与密钥验证频率' : 'Auto-Lock & Re-Authentication Policy'}
                </h3>

                <div className="space-y-2">
                  <label className="flex items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 cursor-pointer">
                    <input
                      type="radio"
                      name="lockMode"
                      checked={policy.lockMode === 'on_close_only'}
                      onChange={() => setPolicy((p) => ({ ...p, lockMode: 'on_close_only' }))}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-medium text-white">
                        {locale === 'zh'
                          ? '仅在软件关闭后重新打开时要求输入密钥'
                          : 'Require password only when reopening app'}
                      </div>
                      <div className="text-slate-400 mt-0.5">
                        {locale === 'zh'
                          ? '软件运行期间不自动超时上锁（仍可点击右上角 🔒 立即手动锁住）。'
                          : 'Stays unlocked while running (you can still click 🔒 at top-right anytime).'}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 cursor-pointer">
                    <input
                      type="radio"
                      name="lockMode"
                      checked={policy.lockMode === 'timed'}
                      onChange={() => setPolicy((p) => ({ ...p, lockMode: 'timed' }))}
                      className="mt-0.5"
                    />
                    <div className="flex-1 space-y-2">
                      <div className="font-medium text-white">
                        {locale === 'zh'
                          ? '软件打开后按时间自动锁住并要求重新输入密钥'
                          : 'Auto-lock after configured duration'}
                      </div>
                      {policy.lockMode === 'timed' && (
                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400">
                              {locale === 'zh' ? '时长 (分钟):' : 'Minutes:'}
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={1440}
                              value={policy.lockAfterMinutes}
                              onChange={(e) =>
                                setPolicy((p) => ({
                                  ...p,
                                  lockAfterMinutes: Number(e.target.value) || 15
                                }))
                              }
                              className="w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                            />
                          </div>
                          <select
                            value={policy.timerBasis}
                            onChange={(e) =>
                              setPolicy((p) => ({
                                ...p,
                                timerBasis: e.target.value as LockPolicy['timerBasis']
                              }))
                            }
                            className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-white"
                          >
                            <option value="idle">
                              {locale === 'zh' ? '无操作超时后锁定' : 'After inactivity'}
                            </option>
                            <option value="elapsed">
                              {locale === 'zh' ? '解锁后固定间隔锁定' : 'Fixed interval after unlock'}
                            </option>
                          </select>
                        </div>
                      )}
                    </div>
                  </label>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleSavePolicy()}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer"
                  >
                    {locale === 'zh' ? '保存锁屏策略' : 'Save Lock Policy'}
                  </button>
                  {savedNotice && (
                    <span className="text-emerald-400">
                      {locale === 'zh' ? '已保存' : 'Saved'}
                    </span>
                  )}
                </div>
              </div>
            )}

            {tab === 'vault' && (
              <VaultPanel
                locale={locale}
                vaultStatus={vaultStatus}
                hosts={hosts}
                onVaultUpdated={onVaultUpdated}
              />
            )}

            {tab === 'ai' && (
              <AiProvidersPanel
                locale={locale}
                activeProvider={activeLlmProvider}
                onActiveProviderChanged={onActiveLlmProviderChanged}
              />
            )}

            {tab === 'interfaces' && <AgentInterfacesPanel locale={locale} />}
          </div>
        </div>
      </div>
    </div>
  );
};
