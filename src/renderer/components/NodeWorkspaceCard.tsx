import React, { useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Trash2,
  Server,
  Unplug,
  Plug,
  EyeOff
} from 'lucide-react';
import type {
  HostConnectionStatus,
  Locale,
  NodeTelemetry,
  PublicHostInfo
} from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';
import { SshTerminalPane } from './SshTerminalPane';
import { BtopMonitorPane } from './BtopMonitorPane';

interface NodeWorkspaceCardProps {
  host: PublicHostInfo;
  status?: HostConnectionStatus;
  telemetry?: NodeTelemetry;
  locale: Locale;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onDisconnect: () => void;
  onConnect: () => void;
  onCollapse: () => void;
  onRequestDelete: () => void;
  onReconnect: () => void;
  onRestartBtop: () => void;
  onToggleSmartIntercept: (enabled: boolean) => void;
}

export const NodeWorkspaceCard: React.FC<NodeWorkspaceCardProps> = ({
  host,
  status,
  telemetry,
  locale,
  isMaximized,
  onToggleMaximize,
  onDisconnect,
  onConnect,
  onCollapse,
  onRequestDelete,
  onReconnect,
  onRestartBtop,
  onToggleSmartIntercept
}) => {
  const t = UI_TEXT[locale];
  const [splitPct, setSplitPct] = useState(58);
  const isActiveConn =
    status?.state === 'connected' ||
    status?.state === 'connecting' ||
    status?.state === 'reconnecting';
  const stateColor =
    status?.state === 'connected'
      ? 'bg-emerald-400'
      : status?.state === 'connecting' || status?.state === 'reconnecting'
        ? 'bg-amber-400 animate-pulse'
        : status?.state === 'error' || status?.state === 'timeout'
          ? 'bg-rose-400'
          : 'bg-slate-500';

  return (
    <div className="flex flex-col h-full w-full rounded-xl border border-slate-800 bg-[#0d1320] overflow-hidden shadow-lg min-h-0 min-w-0">
      {/* Node Header */}
      <div className="h-9 px-3 bg-[#11192b] border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`h-2 w-2 rounded-full shrink-0 ${stateColor}`} />
          <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="text-xs font-semibold text-white truncate">{host.name}</span>
          <span className="text-[11px] font-mono text-slate-400 truncate hidden sm:inline">
            {host.username}@{host.host}:{host.port}
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
            {host.detectedArch}
          </span>
          {host.gpuNames && host.gpuNames.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 shrink-0 truncate max-w-[140px]">
              {host.gpuNames[0]}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isActiveConn ? (
            <button
              type="button"
              onClick={onDisconnect}
              title={locale === 'zh' ? '断开连接（保留服务器与保险箱配置）' : 'Disconnect (keeps server config & sudo)'}
              className="px-2 py-0.5 rounded-md border border-slate-700/80 bg-slate-800/80 hover:border-amber-500/40 hover:bg-amber-500/15 hover:text-amber-200 text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <Unplug className="w-3 h-3" />
              <span>{t.disconnect}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onConnect}
              title={locale === 'zh' ? '重新连接此服务器' : 'Connect to server'}
              className="px-2 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <Plug className="w-3 h-3" />
              <span>{t.connect}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCollapse}
            title={locale === 'zh' ? '折叠隐藏（保留连接与配置）' : 'Collapse & hide from grid'}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleMaximize}
            title={
              isMaximized
                ? locale === 'zh'
                  ? '恢复多节点网格'
                  : 'Restore Grid'
                : locale === 'zh'
                  ? '最大化此节点'
                  : 'Maximize'
            }
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onRequestDelete}
            title={locale === 'zh' ? '彻底删除服务器（含保险箱配置）' : 'Delete Server from Vault'}
            className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Left Terminal + Right btop Monitor */}
      <div className="flex-1 flex min-h-0 min-w-0">
        <div style={{ width: `${splitPct}%` }} className="h-full min-w-0">
          <SshTerminalPane
            host={host}
            status={status}
            locale={locale}
            onToggleSmartIntercept={onToggleSmartIntercept}
            onReconnect={onReconnect}
            onDisconnect={onDisconnect}
            onCollapse={onCollapse}
          />
        </div>

        {/* Splitter handle */}
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            const parent = e.currentTarget.parentElement;
            if (!parent) return;
            const rect = parent.getBoundingClientRect();
            const onMove = (moveEvt: MouseEvent) => {
              const pct = ((moveEvt.clientX - rect.left) / rect.width) * 100;
              setSplitPct(Math.min(78, Math.max(30, pct)));
            };
            const onUp = () => {
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
          }}
          className="w-1 bg-slate-800 hover:bg-blue-500/70 cursor-col-resize shrink-0 transition-colors"
          title={locale === 'zh' ? '拖动调整终端与 btop 比例' : 'Drag to resize terminal & btop'}
        />

        <div style={{ width: `${100 - splitPct}%` }} className="h-full min-w-0">
          <BtopMonitorPane
            hostId={host.id}
            status={status}
            telemetry={telemetry}
            locale={locale}
            onRestartBtop={onRestartBtop}
          />
        </div>
      </div>
    </div>
  );
};
