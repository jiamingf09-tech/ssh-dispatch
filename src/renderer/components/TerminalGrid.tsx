import React, { useEffect, useState } from 'react';
import {
  Server,
  Plus,
  EyeOff,
  Eye,
  Unplug,
  Plug,
  Trash2,
  AlertTriangle
} from 'lucide-react';
import type {
  HostConnectionStatus,
  Locale,
  NodeTelemetry,
  PublicHostInfo
} from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';
import { NodeWorkspaceCard } from './NodeWorkspaceCard';

interface TerminalGridProps {
  hosts: PublicHostInfo[];
  statuses: Record<string, HostConnectionStatus>;
  telemetries: Record<string, NodeTelemetry>;
  locale: Locale;
  onAddServer: () => void;
  onRemoveHost: (hostId: string) => void;
  onDisconnect: (hostId: string) => void;
  onConnect: (hostId: string) => void;
  onReconnect: (hostId: string) => void;
  onRestartBtop: (hostId: string) => void;
  onToggleSmartIntercept: (hostId: string, enabled: boolean) => void;
}

export const TerminalGrid: React.FC<TerminalGridProps> = ({
  hosts,
  statuses,
  telemetries,
  locale,
  onAddServer,
  onRemoveHost,
  onDisconnect,
  onConnect,
  onReconnect,
  onRestartBtop,
  onToggleSmartIntercept
}) => {
  const t = UI_TEXT[locale];
  const [maximizedHostId, setMaximizedHostId] = useState<string | null>(null);
  const [collapsedHostIds, setCollapsedHostIds] = useState<Set<string>>(() => new Set());
  const [pendingDeleteHostId, setPendingDeleteHostId] = useState<string | null>(null);

  useEffect(() => {
    const validIds = new Set(hosts.map((h) => h.id));
    setCollapsedHostIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    if (maximizedHostId && !validIds.has(maximizedHostId)) {
      setMaximizedHostId(null);
    }
    if (pendingDeleteHostId && !validIds.has(pendingDeleteHostId)) {
      setPendingDeleteHostId(null);
    }
  }, [hosts, maximizedHostId, pendingDeleteHostId]);

  useEffect(() => {
    if (!pendingDeleteHostId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingDeleteHostId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDeleteHostId]);

  if (hosts.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-md text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400">
            <Server className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-semibold text-white">{t.noNodesTitle}</h2>
          <p className="text-xs text-slate-400 leading-relaxed">{t.noNodesDesc}</p>
          <button
            type="button"
            onClick={onAddServer}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{t.addServer}</span>
          </button>
        </div>
      </div>
    );
  }

  const collapseHost = (hostId: string) => {
    setCollapsedHostIds((prev) => {
      const next = new Set(prev);
      next.add(hostId);
      return next;
    });
    if (maximizedHostId === hostId) {
      setMaximizedHostId(null);
    }
  };

  const expandHost = (hostId: string) => {
    setCollapsedHostIds((prev) => {
      if (!prev.has(hostId)) return prev;
      const next = new Set(prev);
      next.delete(hostId);
      return next;
    });
  };

  const expandAll = () => {
    setCollapsedHostIds(new Set());
  };

  const visibleHosts = hosts.filter((h) => !collapsedHostIds.has(h.id));
  const collapsedHosts = hosts.filter((h) => collapsedHostIds.has(h.id));
  const activeMaximizedId =
    maximizedHostId && !collapsedHostIds.has(maximizedHostId) ? maximizedHostId : null;

  // Dynamic auto-layout grid: 1 -> 1x1, 2 -> 1x2, 3-4 -> 2x2, 5+ -> responsive grid
  let gridClass = 'grid-cols-1 grid-rows-1';
  if (!activeMaximizedId) {
    if (visibleHosts.length === 2) {
      gridClass = 'grid-cols-1 grid-rows-2';
    } else if (visibleHosts.length === 3 || visibleHosts.length === 4) {
      gridClass = 'grid-cols-2 grid-rows-2';
    } else if (visibleHosts.length >= 5) {
      gridClass = 'grid-cols-2 xl:grid-cols-3 auto-rows-[minmax(360px,1fr)] overflow-y-auto';
    }
  }

  const pendingDeleteHost = pendingDeleteHostId
    ? hosts.find((h) => h.id === pendingDeleteHostId) ?? null
    : null;
  const pendingDeleteStatus = pendingDeleteHost ? statuses[pendingDeleteHost.id] : undefined;
  const pendingDeleteIsActive =
    pendingDeleteStatus?.state === 'connected' ||
    pendingDeleteStatus?.state === 'connecting' ||
    pendingDeleteStatus?.state === 'reconnecting';

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      {/* Collapsed-All Empty Placeholder */}
      {visibleHosts.length === 0 && (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md text-center space-y-4 rounded-2xl border border-slate-800 bg-[#0d1320] px-8 py-7 shadow-xl">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-300">
              <EyeOff className="w-6 h-6" />
            </div>
            <h3 className="text-base font-semibold text-white">
              {locale === 'zh' ? '所有服务器已折叠隐藏' : 'All Mounted Servers Are Collapsed'}
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              {locale === 'zh'
                ? '已隐藏的服务器仍保留配置、终端会话与 sudo 凭据，可在下方栏位单独管理或一键展开全部。'
                : 'Collapsed servers preserve their Vault configuration, sudo credentials, and session state. Expand individual hosts from the dock below or expand all.'}
            </p>
            <button
              type="button"
              onClick={expandAll}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              <span>{t.expandAllNodes}</span>
            </button>
          </div>
        </div>
      )}

      {/* Keep all live NodeWorkspaceCards mounted so terminals preserve scrollback & PTY state */}
      <div
        className={
          visibleHosts.length === 0
            ? 'hidden'
            : `flex-1 grid ${gridClass} gap-2.5 p-2.5 min-h-0 min-w-0`
        }
      >
        {hosts.map((host) => {
          const isCardShown = activeMaximizedId
            ? host.id === activeMaximizedId
            : !collapsedHostIds.has(host.id);
          return (
            <div
              key={host.id}
              className={isCardShown ? 'h-full min-h-0 min-w-0' : 'hidden'}
            >
              <NodeWorkspaceCard
                host={host}
                status={statuses[host.id]}
                telemetry={telemetries[host.id]}
                locale={locale}
                isMaximized={activeMaximizedId === host.id}
                onToggleMaximize={() =>
                  setMaximizedHostId((prev) => (prev === host.id ? null : host.id))
                }
                onDisconnect={() => onDisconnect(host.id)}
                onConnect={() => onConnect(host.id)}
                onCollapse={() => collapseHost(host.id)}
                onRequestDelete={() => setPendingDeleteHostId(host.id)}
                onReconnect={() => onReconnect(host.id)}
                onRestartBtop={() => onRestartBtop(host.id)}
                onToggleSmartIntercept={(en) => onToggleSmartIntercept(host.id, en)}
              />
            </div>
          );
        })}
      </div>

      {/* Collapsed Servers Dock Bar */}
      {collapsedHosts.length > 0 && (
        <div className="bg-[#0d1320] border-t border-slate-800 px-3 py-1.5 flex items-center gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400 shrink-0">
            <EyeOff className="w-3.5 h-3.5" />
            <span>
              {t.collapsedNodes} ({collapsedHosts.length})
            </span>
          </div>

          {collapsedHosts.map((host) => {
            const st = statuses[host.id];
            const isConn =
              st?.state === 'connected' ||
              st?.state === 'connecting' ||
              st?.state === 'reconnecting';
            const dotClass =
              st?.state === 'connected'
                ? 'bg-emerald-400'
                : st?.state === 'connecting' || st?.state === 'reconnecting'
                  ? 'bg-amber-400 animate-pulse'
                  : st?.state === 'error' || st?.state === 'timeout'
                    ? 'bg-rose-400'
                    : 'bg-slate-500';
            const statusText =
              st?.state === 'connected'
                ? locale === 'zh'
                  ? '在线'
                  : 'Online'
                : st?.state === 'connecting' || st?.state === 'reconnecting'
                  ? locale === 'zh'
                    ? '连接中'
                    : 'Connecting'
                  : st?.state === 'error' || st?.state === 'timeout'
                    ? locale === 'zh'
                      ? '异常'
                      : 'Error'
                    : locale === 'zh'
                      ? '已断开'
                      : 'Disconnected';

            return (
              <div
                key={host.id}
                className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/90 px-2 py-1 text-xs"
              >
                <button
                  type="button"
                  onClick={() => expandHost(host.id)}
                  title={locale === 'zh' ? '点击展开到网格' : 'Click to expand'}
                  className="flex items-center gap-1.5 pr-1 text-slate-200 hover:text-white cursor-pointer"
                >
                  <span className={`h-2 w-2 rounded-full shrink-0 ${dotClass}`} />
                  <span className="font-medium max-w-[140px] truncate">{host.name}</span>
                  <span className="text-[10px] text-slate-400">{statusText}</span>
                </button>
                {isConn ? (
                  <button
                    type="button"
                    onClick={() => onDisconnect(host.id)}
                    title={locale === 'zh' ? '断开连接' : 'Disconnect'}
                    className="p-1 rounded text-slate-400 hover:text-amber-300 hover:bg-slate-800 cursor-pointer"
                  >
                    <Unplug className="w-3 h-3" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onConnect(host.id);
                      expandHost(host.id);
                    }}
                    title={locale === 'zh' ? '重新连接并展开' : 'Connect & Expand'}
                    className="p-1 rounded text-emerald-400 hover:text-emerald-300 hover:bg-slate-800 cursor-pointer"
                  >
                    <Plug className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => expandHost(host.id)}
                  title={t.expandNode}
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDeleteHostId(host.id)}
                  title={locale === 'zh' ? '删除服务器' : 'Delete Server'}
                  className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={expandAll}
            className="ml-auto px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/90 hover:bg-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            <Eye className="w-3 h-3" />
            <span>{t.expandAllNodes}</span>
          </button>
        </div>
      )}

      {/* Delete Server Confirmation Modal */}
      {pendingDeleteHost && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPendingDeleteHostId(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1320] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="text-sm font-semibold text-white">{t.deleteServerTitle}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">{t.deleteServerWarn}</p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white truncate">
                  {pendingDeleteHost.name}
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                  {pendingDeleteHost.detectedArch}
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-400 truncate">
                {pendingDeleteHost.username}@{pendingDeleteHost.host}:{pendingDeleteHost.port}
              </div>
              {pendingDeleteHost.osPrettyName && (
                <div className="text-[10px] text-slate-500 truncate">
                  {pendingDeleteHost.osPrettyName}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
              {pendingDeleteIsActive && (
                <button
                  type="button"
                  onClick={() => {
                    onDisconnect(pendingDeleteHost.id);
                    setPendingDeleteHostId(null);
                  }}
                  className="mr-auto px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  <span>{t.disconnectOnly}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setPendingDeleteHostId(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = pendingDeleteHost.id;
                  setPendingDeleteHostId(null);
                  onRemoveHost(id);
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t.confirmDelete}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
