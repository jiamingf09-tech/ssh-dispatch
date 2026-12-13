import React from 'react';
import {
  Lock,
  Plus,
  Settings,
  Cpu,
  Server,
  Globe,
  Bot
} from 'lucide-react';
import type {
  ExternalInterfaceStatus,
  Locale,
  LlmProviderType,
  ScheduledJob
} from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';

interface TopBarProps {
  locale: Locale;
  onToggleLocale: () => void;
  hostCount: number;
  connectedCount: number;
  jobs: ScheduledJob[];
  activeLlmProvider: LlmProviderType;
  interfaceStatus: ExternalInterfaceStatus | null;
  onAddServer: () => void;
  onToggleScheduler: () => void;
  onOpenSettings: () => void;
  onLockApp: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  locale,
  onToggleLocale,
  hostCount,
  connectedCount,
  jobs,
  activeLlmProvider,
  interfaceStatus,
  onAddServer,
  onToggleScheduler,
  onOpenSettings,
  onLockApp
}) => {
  const t = UI_TEXT[locale];
  const runningCount = jobs.filter((j) => j.status === 'running' || j.status === 'probing_gpu').length;
  const queuedCount = jobs.filter((j) => j.status === 'queued').length;

  return (
    <header className="h-12 app-drag bg-[#0d1320] border-b border-slate-800/90 flex items-center justify-between pl-20 pr-3 select-none shrink-0">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
          <span className="text-sm font-semibold tracking-tight text-white">SSH-Dispatch</span>
        </div>

        <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-400 bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-1">
          <Server className="w-3.5 h-3.5 text-blue-400" />
          <span>
            {connectedCount}/{hostCount} {t.activeNodes}
          </span>
        </div>

        {interfaceStatus && (
          <div className="hidden lg:flex items-center gap-2 text-[11px] text-slate-400 bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-1">
            <Bot className="w-3.5 h-3.5 text-violet-400" />
            <span>Pi: {activeLlmProvider}</span>
            <span className="text-slate-700">|</span>
            <span>HTTP :{interfaceStatus.httpPort}</span>
            {interfaceStatus.sshProxyRunning && (
              <>
                <span className="text-slate-700">|</span>
                <span className="text-emerald-400">SSH :{interfaceStatus.sshProxyPort}</span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="app-no-drag flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleScheduler}
          className="px-2.5 py-1.5 rounded-lg border border-slate-700/80 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
        >
          <Cpu className="w-3.5 h-3.5 text-amber-400" />
          <span>{t.schedulerQueue}</span>
          {(runningCount > 0 || queuedCount > 0) && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-mono text-[10px]">
              {runningCount}R/{queuedCount}Q
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onAddServer}
          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t.addServer}</span>
        </button>

        <button
          type="button"
          onClick={onToggleLocale}
          title="Switch Language / 切换语言"
          className="p-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
        >
          <Globe className="w-3.5 h-3.5" />
          <span>{locale === 'zh' ? '中' : 'EN'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={t.settings}
          className="p-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onLockApp}
          title={t.lockApp}
          aria-label={t.lockApp}
          className="px-2.5 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-medium flex items-center gap-1 cursor-pointer"
        >
          <Lock className="w-3.5 h-3.5" />
          <span>🔒</span>
        </button>
      </div>
    </header>
  );
};
