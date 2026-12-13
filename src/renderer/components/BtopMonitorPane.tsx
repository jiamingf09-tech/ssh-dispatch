import React, { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Activity, RefreshCw, PowerOff } from 'lucide-react';
import type { HostConnectionStatus, Locale, NodeTelemetry } from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';

interface BtopMonitorPaneProps {
  hostId: string;
  status?: HostConnectionStatus;
  telemetry?: NodeTelemetry;
  locale: Locale;
  onRestartBtop: () => void;
}

export const BtopMonitorPane: React.FC<BtopMonitorPaneProps> = ({
  hostId,
  status,
  telemetry,
  locale,
  onRestartBtop
}) => {
  const t = UI_TEXT[locale];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      fontSize: 11,
      lineHeight: 1.05,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, monospace',
      theme: {
        background: '#070b13',
        foreground: '#cbd5e1'
      },
      allowProposedApi: true,
      scrollback: 500
    });

    const fitAddon = new FitAddon();
    const unicodeAddon = new Unicode11Addon();
    term.loadAddon(fitAddon);
    term.loadAddon(unicodeAddon);
    term.unicode.activeVersion = '11';

    term.open(el);
    fitAddon.fit();
    termRef.current = term;
    window.sshDispatch.resizeBtop(hostId, term.cols, term.rows);

    const resizeDisp = term.onResize(({ cols, rows }) => {
      window.sshDispatch.resizeBtop(hostId, cols, rows);
    });

    const unsubBtop = window.sshDispatch.onBtopData((payload) => {
      if (payload.hostId === hostId) {
        term.write(payload.data);
      }
    });

    const observer = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fitAddon.fit();
      } catch {
        // ignore
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      unsubBtop();
      resizeDisp.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [hostId]);

  useEffect(() => {
    if (status?.state === 'disconnected') {
      termRef.current?.reset();
    }
  }, [status?.state]);

  const ramPct =
    telemetry && telemetry.ramTotalMB > 0
      ? Math.round((telemetry.ramUsedMB / telemetry.ramTotalMB) * 100)
      : 0;

  const isDisconnected = status?.state === 'disconnected';
  const showBtopTerminal = !isDisconnected;

  return (
    <div className="flex flex-col h-full w-full bg-[#070b13] min-w-0">
      <div className="h-8 px-2.5 bg-[#0d1422] border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] min-w-0">
          <Activity
            className={`w-3.5 h-3.5 shrink-0 ${isDisconnected ? 'text-slate-500' : 'text-emerald-400'}`}
          />
          <span className="font-medium text-slate-300 shrink-0">btop</span>
          {isDisconnected ? (
            <span className="text-[10px] text-slate-400 truncate">
              {status?.btopMessage || (locale === 'zh' ? '已断开' : 'Disconnected')}
            </span>
          ) : telemetry ? (
            <div className="flex items-center gap-1.5 text-[10px] font-mono truncate">
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                CPU {telemetry.cpuPercent.toFixed(0)}%
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300">
                RAM {ramPct}%
              </span>
              {telemetry.gpus.length > 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">
                  GPU {telemetry.gpus[0].utilizationPercent.toFixed(0)}%
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-500">
                  No GPU
                </span>
              )}
            </div>
          ) : (
            <span className="text-[10px] text-slate-500 truncate">
              {status?.btopMessage || 'Waiting...'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onRestartBtop}
          title={t.restartBtop}
          disabled={isDisconnected}
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
        >
          <RefreshCw className="w-3 h-3" />
        </button>
      </div>

      {status?.state === 'connected' && status?.btopState === 'installing' && (
        <div className="px-3 py-1 bg-blue-500/10 border-b border-blue-500/20 text-[11px] text-blue-300">
          {status.btopMessage}
        </div>
      )}
      {status?.state === 'connected' && status?.btopState === 'error' && (
        <div className="px-3 py-1 bg-rose-500/10 border-b border-rose-500/20 text-[11px] text-rose-300">
          btop: {status.btopMessage}
        </div>
      )}

      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div
          ref={containerRef}
          className={`h-full w-full p-1 overflow-hidden ${showBtopTerminal ? '' : 'hidden'}`}
        />
        {isDisconnected && (
          <div className="h-full w-full flex flex-col items-center justify-center gap-2 text-center px-4 text-slate-500">
            <PowerOff className="w-5 h-5 text-slate-600" />
            <div className="text-xs font-medium text-slate-400">
              {status?.btopMessage || (locale === 'zh' ? '监控已停止' : 'Monitor stopped')}
            </div>
            <div className="text-[11px] text-slate-500 max-w-xs">
              {locale === 'zh'
                ? status?.messageZh || 'SSH 已断开连接，右侧性能监控已暂停'
                : status?.messageEn || 'SSH is disconnected; resource monitor is paused'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
