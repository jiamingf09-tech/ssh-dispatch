import React, { useEffect, useState } from 'react';
import { Copy, Check, Key, Terminal, Server, Plus, Trash2 } from 'lucide-react';
import type {
  ExternalInterfaceStatus,
  Locale,
  SshAuthorizedKeyEntry
} from '../../../shared/types';

interface AgentInterfacesPanelProps {
  locale: Locale;
}

export const AgentInterfacesPanel: React.FC<AgentInterfacesPanelProps> = ({ locale }) => {
  const [status, setStatus] = useState<ExternalInterfaceStatus | null>(null);
  const [proxyEnabled, setProxyEnabled] = useState(true);
  const [proxyPort, setProxyPort] = useState(2222);
  const [sshKeys, setSshKeys] = useState<SshAuthorizedKeyEntry[]>([]);
  const [newKeyLabel, setNewKeyLabel] = useState('Worker Agent Key');
  const [newKeyPub, setNewKeyPub] = useState('');
  const [copiedBlock, setCopiedBlock] = useState<string | null>(null);

  const load = async () => {
    const [st, keys] = await Promise.all([
      window.sshDispatch.getInterfaceStatus(),
      window.sshDispatch.listSshAuthorizedKeys()
    ]);
    setStatus(st);
    setProxyEnabled(st.sshProxyEnabled);
    setProxyPort(st.sshProxyPort);
    setSshKeys(keys);
  };

  useEffect(() => {
    void load();
  }, []);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedBlock(id);
    setTimeout(() => setCopiedBlock(null), 1500);
  };

  const handleSaveProxy = async () => {
    await window.sshDispatch.updateSshProxy(proxyEnabled, proxyPort);
    await load();
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyPub.trim()) return;
    const keys = await window.sshDispatch.addSshAuthorizedKey(newKeyLabel, newKeyPub);
    setSshKeys(keys);
    setNewKeyPub('');
    await load();
  };

  const handleImportLocal = async () => {
    const keys = await window.sshDispatch.importLocalSshKeys();
    setSshKeys(keys);
    await load();
  };

  const handleRemoveKey = async (id: string) => {
    const keys = await window.sshDispatch.removeSshAuthorizedKey(id);
    setSshKeys(keys);
    await load();
  };

  const mcpPath = status?.mcpScriptPath || '/Users/noir/ssh-dispatch/bin/ssh-dispatch-mcp.mjs';
  const cliPath = status?.cliScriptPath || '/Users/noir/ssh-dispatch/bin/ssh-dispatch.mjs';

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'ssh-dispatch': {
          command: 'node',
          args: [mcpPath]
        }
      }
    },
    null,
    2
  );

  const cliSnippet = `node "${cliPath}" exec --node auto "python train.py"`;
  const sshProxyCmd = `ssh -p ${proxyPort} auto@127.0.0.1 "python train.py --epochs 10"`;

  return (
    <div className="space-y-4 text-xs">
      {/* 1. HTTP REST & CLI */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Terminal className="w-4 h-4 text-blue-400" />
            <span>
              {locale === 'zh'
                ? '本地 HTTP REST API 与 Worker CLI'
                : 'Local HTTP REST API & Worker CLI'}
            </span>
          </div>
          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[11px]">
            127.0.0.1:{status?.httpPort ?? 17880}
          </span>
        </div>
        <p className="text-slate-400">
          {locale === 'zh'
            ? '工作 Agent 可通过 CLI 或 HTTP POST /api/v1/jobs 提交命令，自动经过 Pi 算力分析、GPU 检测与 Slurm 排队。凭证已安全写入 ~/.ssh-dispatch/agent-endpoint.json。'
            : 'Worker agents can submit tasks via CLI or HTTP POST /api/v1/jobs through Pi analysis, GPU Guard & Slurm queue.'}
        </p>
        <div className="rounded-lg bg-[#0a0f1a] border border-slate-800 p-2.5 font-mono text-[11px] text-sky-300 flex items-center justify-between gap-2">
          <span className="truncate">{cliSnippet}</span>
          <button
            type="button"
            onClick={() => copyText('cli', cliSnippet)}
            className="shrink-0 p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
          >
            {copiedBlock === 'cli' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      </section>

      {/* 2. MCP Server */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white">
            {locale === 'zh'
              ? 'MCP Server (Claude Code / Cursor / Pi 直接挂载)'
              : 'MCP Server (Claude Code / Cursor / Pi)'}
          </span>
          <button
            type="button"
            onClick={() => copyText('mcp', mcpSnippet)}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            {copiedBlock === 'mcp' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{locale === 'zh' ? '复制 MCP 配置' : 'Copy MCP JSON'}</span>
          </button>
        </div>
        <pre className="rounded-lg bg-[#0a0f1a] border border-slate-800 p-2.5 font-mono text-[11px] text-slate-300 overflow-x-auto">
          {mcpSnippet}
        </pre>
      </section>

      {/* 3. Local SSH Proxy Server */}
      <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Server className="w-4 h-4 text-violet-400" />
            <span>
              {locale === 'zh'
                ? '本地标准 SSH 调度代理端口 (透明接管 Agent SSH)'
                : 'Local SSH Scheduler Proxy (Transparent Agent SSH)'}
            </span>
          </div>
          <span
            className={`px-2 py-0.5 rounded font-mono text-[11px] ${
              status?.sshProxyRunning
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-slate-800 text-slate-400'
            }`}
          >
            {status?.sshProxyRunning ? `127.0.0.1:${status.sshProxyPort}` : 'Stopped'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={proxyEnabled}
              onChange={(e) => setProxyEnabled(e.target.checked)}
            />
            <span>{locale === 'zh' ? '启用本地 SSH 代理' : 'Enable SSH Proxy'}</span>
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Port:</span>
            <input
              type="number"
              value={proxyPort}
              onChange={(e) => setProxyPort(Number(e.target.value) || 2222)}
              className="w-24 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white font-mono"
            />
          </div>
          <button
            type="button"
            onClick={() => void handleSaveProxy()}
            className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
          >
            {locale === 'zh' ? '应用端口设置' : 'Apply'}
          </button>
        </div>

        <div className="rounded-lg bg-[#0a0f1a] border border-slate-800 p-2.5 font-mono text-[11px] text-violet-300 flex items-center justify-between gap-2">
          <span className="truncate">{sshProxyCmd}</span>
          <button
            type="button"
            onClick={() => copyText('ssh', sshProxyCmd)}
            className="shrink-0 p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
          >
            {copiedBlock === 'ssh' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="pt-2 border-t border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <Key className="w-3.5 h-3.5 text-amber-400" />
              <span>{locale === 'zh' ? '授权公钥 (Authorized Keys)' : 'Authorized Public Keys'}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleImportLocal()}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
            >
              {locale === 'zh' ? '导入本机 ~/.ssh/*.pub' : 'Import ~/.ssh/*.pub'}
            </button>
          </div>

          <form onSubmit={handleAddKey} className="flex gap-2">
            <input
              value={newKeyLabel}
              onChange={(e) => setNewKeyLabel(e.target.value)}
              placeholder="Label"
              className="w-36 rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-white"
            />
            <input
              value={newKeyPub}
              onChange={(e) => setNewKeyPub(e.target.value)}
              placeholder="ssh-ed25519 AAAA..."
              className="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 font-mono text-white"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'zh' ? '添加' : 'Add'}</span>
            </button>
          </form>

          {sshKeys.map((k) => (
            <div
              key={k.id}
              className="rounded-lg border border-slate-800 bg-[#111827] px-3 py-1.5 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <span className="text-white font-medium">{k.label}</span>
                <span className="ml-2 font-mono text-[10px] text-slate-400">{k.fingerprint}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleRemoveKey(k.id)}
                className="p-1 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
