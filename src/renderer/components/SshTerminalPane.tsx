import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import {
  Trash2,
  Search,
  Bot,
  Zap,
  Download,
  Terminal as TerminalIcon,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  X,
  Unplug,
  Plug,
  EyeOff
} from 'lucide-react';
import type { HostConnectionStatus, Locale, PublicHostInfo } from '../../shared/types';
import { UI_TEXT } from '../../shared/i18n';
import {
  extractShellPromptCommand,
  shouldFastPassTerminalCommand
} from '../../shared/terminalRules';

interface SshTerminalPaneProps {
  host: PublicHostInfo;
  status?: HostConnectionStatus;
  locale: Locale;
  onToggleSmartIntercept: (enabled: boolean) => void;
  onReconnect: () => void;
  onDisconnect?: () => void;
  onCollapse?: () => void;
}

export const SshTerminalPane: React.FC<SshTerminalPaneProps> = ({
  host,
  status,
  locale,
  onToggleSmartIntercept,
  onReconnect,
  onDisconnect,
  onCollapse
}) => {
  const t = UI_TEXT[locale];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const altScreenRef = useRef(false);
  const smartInterceptRef = useRef(host.smartIntercept);
  smartInterceptRef.current = host.smartIntercept;

  const [fontSize, setFontSize] = useState(13);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [snippetsOpen, setSnippetsOpen] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, monospace',
      theme: {
        background: '#0a0f1a',
        foreground: '#e2e8f0',
        cursor: '#60a5fa',
        selectionBackground: 'rgba(59, 130, 246, 0.35)'
      },
      allowProposedApi: true,
      scrollback: 5000
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      void window.sshDispatch.openExternal(uri);
    });
    const unicodeAddon = new Unicode11Addon();

    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(webLinksAddon);
    term.loadAddon(unicodeAddon);
    term.unicode.activeVersion = '11';

    term.open(el);
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;
    searchRef.current = searchAddon;

    window.sshDispatch.resizeTerminal(host.id, term.cols, term.rows);

    const dataDisposable = term.onData((data) => {
      if (
        data === '\r' &&
        smartInterceptRef.current &&
        !altScreenRef.current
      ) {
        const buf = term.buffer.active;
        const line = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? '';
        const cmd = extractShellPromptCommand(line);
        if (cmd && !shouldFastPassTerminalCommand(cmd)) {
          // Cancel raw remote input line and route through Pi Slurm Scheduler
          window.sshDispatch.writeTerminal(host.id, '\x03');
          term.writeln(
            `\r\n\x1b[36m[Pi Slurm] 检测到算力/重负载命令，正在分析资源并调度: ${cmd}\r\n` +
              `[Pi Slurm] Heavy/compute command intercepted for Pi resource scheduling: ${cmd}\x1b[0m`
          );
          void window.sshDispatch.submitTerminalCommand(host.id, cmd);
          return;
        }
      }
      window.sshDispatch.writeTerminal(host.id, data);
    });

    const resizeDisposable = term.onResize(({ cols, rows }) => {
      window.sshDispatch.resizeTerminal(host.id, cols, rows);
    });

    const unsubTermData = window.sshDispatch.onTermData((payload) => {
      if (payload.hostId !== host.id) return;
      if (payload.data.includes('\x1b[?1049h')) altScreenRef.current = true;
      if (payload.data.includes('\x1b[?1049l')) altScreenRef.current = false;
      term.write(payload.data);
    });

    const observer = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fitAddon.fit();
      } catch {
        // ignore layout collapse
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      unsubTermData();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [host.id]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.fontSize = fontSize;
      fitRef.current?.fit();
    }
  }, [fontSize]);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const clearTerminal = () => {
    termRef.current?.clear();
  };

  const exportLog = () => {
    const term = termRef.current;
    if (!term) return;
    const lines: string[] = [];
    const buf = term.buffer.active;
    for (let i = 0; i < buf.length; i++) {
      const l = buf.getLine(i)?.translateToString(true);
      if (l !== undefined) lines.push(l);
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${host.name}-terminal.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const runSnippet = (cmd: string) => {
    setSnippetsOpen(false);
    window.sshDispatch.writeTerminal(host.id, `${cmd}\r`);
    termRef.current?.focus();
  };

  const handlePaste = async () => {
    const text = await navigator.clipboard.readText();
    if (text) {
      window.sshDispatch.writeTerminal(host.id, text);
    }
  };

  const isCleanDisconnect = status?.state === 'disconnected';

  const isActiveConn =
    status?.state === 'connected' ||
    status?.state === 'connecting' ||
    status?.state === 'reconnecting';

  const isDropped =
    status &&
    !isCleanDisconnect &&
    (status.state === 'timeout' ||
      status.state === 'reconnecting' ||
      status.state === 'error');

  return (
    <div className="relative flex flex-col h-full w-full bg-[#0a0f1a] min-w-0">
      {/* Terminal Toolbar */}
      <div className="h-8 px-2.5 bg-[#0f1625] border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <TerminalIcon className="w-3.5 h-3.5 text-blue-400" />
          <span className="font-medium text-slate-300">TTY</span>
          <button
            type="button"
            onClick={() => onToggleSmartIntercept(!host.smartIntercept)}
            title={host.smartIntercept ? t.smartInterceptOn : t.smartInterceptOff}
            className={`ml-1 px-2 py-0.5 rounded-md border text-[10px] flex items-center gap-1 cursor-pointer ${
              host.smartIntercept
                ? 'border-violet-500/40 bg-violet-500/15 text-violet-300'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            {host.smartIntercept ? <Bot className="w-3 h-3" /> : <Zap className="w-3 h-3" />}
            <span>{host.smartIntercept ? 'Pi Smart' : 'Direct PTY'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 relative">
          <button
            type="button"
            onClick={() => setSnippetsOpen((v) => !v)}
            className="px-1.5 py-0.5 rounded text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            {locale === 'zh' ? '快捷指令' : 'Snippets'}
          </button>
          {snippetsOpen && (
            <div className="absolute right-0 top-7 z-30 w-56 rounded-xl border border-slate-700 bg-[#111827] p-1 shadow-xl text-xs">
              {[
                'nvidia-smi',
                'df -h',
                'free -h',
                'ps aux --sort=-%mem | head -n 15',
                'docker ps'
              ].map((snip) => (
                <button
                  key={snip}
                  type="button"
                  onClick={() => runSnippet(snip)}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-800 font-mono text-[11px] text-slate-200 cursor-pointer"
                >
                  {snip}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => setFontSize((s) => Math.max(10, s - 1))}
            className="px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:bg-slate-800 cursor-pointer"
            title="Zoom Out"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((s) => Math.min(20, s + 1))}
            className="px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:bg-slate-800 cursor-pointer"
            title="Zoom In"
          >
            A+
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title="Find"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={clearTerminal}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title={t.clearTerminal}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={exportLog}
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title="Export Log"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Search Bar */}
      {searchOpen && (
        <div className="px-2.5 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center gap-1.5 text-xs">
          <input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') searchRef.current?.findNext(searchQuery);
              if (e.key === 'Escape') setSearchOpen(false);
            }}
            placeholder={locale === 'zh' ? '搜索终端输出...' : 'Find in terminal...'}
            className="flex-1 bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-xs text-white"
            autoFocus
          />
          <button
            type="button"
            onClick={() => searchRef.current?.findPrevious(searchQuery)}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => searchRef.current?.findNext(searchQuery)}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Clean Disconnect / Power-off / Reconnect-Limit Banner */}
      {isCleanDisconnect && (
        <div className="px-3 py-1.5 bg-slate-800/80 border-b border-slate-700/80 flex items-center justify-between gap-2 text-[11px] text-slate-200">
          <span className="truncate">
            {locale === 'zh' ? status?.messageZh || '已手动断开连接' : status?.messageEn || 'Disconnected manually'}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onReconnect}
              className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 flex items-center gap-1 cursor-pointer"
            >
              <Plug className="w-3 h-3" />
              <span>{t.connect}</span>
            </button>
            {onCollapse && (
              <button
                type="button"
                onClick={onCollapse}
                className="px-2 py-0.5 rounded bg-slate-700/70 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <EyeOff className="w-3 h-3" />
                <span>{t.collapseNode}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reconnect / Timeout Alert Banner */}
      {isDropped && status && (
        <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 flex items-center justify-between text-[11px] text-amber-200">
          <span className="truncate">
            {locale === 'zh' ? status.messageZh : status.messageEn}
          </span>
          <button
            type="button"
            onClick={onReconnect}
            className="shrink-0 ml-2 px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/35 text-amber-100 flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{t.reconnect}</span>
          </button>
        </div>
      )}

      {/* Xterm Viewport */}
      <div
        ref={containerRef}
        className="flex-1 p-1.5 overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
      />

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-50 w-44 rounded-xl border border-slate-700 bg-[#111827] py-1 shadow-2xl text-xs text-slate-200"
        >
          <button
            type="button"
            onClick={() => {
              const sel = termRef.current?.getSelection();
              if (sel) void navigator.clipboard.writeText(sel);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
          >
            {locale === 'zh' ? '复制选中内容' : 'Copy Selection'}
          </button>
          <button
            type="button"
            onClick={() => void handlePaste()}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
          >
            {locale === 'zh' ? '粘贴' : 'Paste'}
          </button>
          <button
            type="button"
            onClick={() => termRef.current?.selectAll()}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
          >
            {locale === 'zh' ? '全选' : 'Select All'}
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            onClick={clearTerminal}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
          >
            {t.clearTerminal}
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 cursor-pointer"
          >
            {locale === 'zh' ? '查找...' : 'Find...'}
          </button>
          {isActiveConn ? (
            <>
              {onDisconnect && (
                <button
                  type="button"
                  onClick={onDisconnect}
                  className="w-full text-left px-3 py-1.5 hover:bg-slate-800 text-amber-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  <span>{locale === 'zh' ? '断开连接' : 'Disconnect'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onReconnect}
                className="w-full text-left px-3 py-1.5 hover:bg-slate-800 text-slate-200 cursor-pointer"
              >
                {t.reconnect}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onReconnect}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800 text-emerald-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Plug className="w-3.5 h-3.5" />
              <span>{locale === 'zh' ? '重新连接' : 'Connect'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
