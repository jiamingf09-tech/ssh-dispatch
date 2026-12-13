import React, { useEffect, useState } from 'react';
import { Bot, Sparkles, RefreshCw, CheckCircle2 } from 'lucide-react';
import type { LlmProviderType, Locale, PublicLlmProviderConfig } from '../../../shared/types';

interface AiProvidersPanelProps {
  locale: Locale;
  activeProvider: LlmProviderType;
  onActiveProviderChanged: (type: LlmProviderType) => void;
}

export const AiProvidersPanel: React.FC<AiProvidersPanelProps> = ({
  locale,
  activeProvider,
  onActiveProviderChanged
}) => {
  const [providers, setProviders] = useState<PublicLlmProviderConfig[]>([]);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [baseUrlDrafts, setBaseUrlDrafts] = useState<Record<string, string>>({});
  const [probingType, setProbingType] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    const list = await window.sshDispatch.listLlmProviders();
    setProviders(list);
    const baseMap: Record<string, string> = {};
    for (const p of list) {
      baseMap[p.type] = p.baseUrl;
    }
    setBaseUrlDrafts(baseMap);
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSave = async (p: PublicLlmProviderConfig) => {
    setMessage(null);
    const updated = await window.sshDispatch.saveLlmProvider({
      type: p.type,
      enabled: true,
      apiKey: keyDrafts[p.type] ? keyDrafts[p.type] : undefined,
      baseUrl: p.type === 'deepseek' ? undefined : baseUrlDrafts[p.type],
      selectedModel: p.selectedModel
    });
    setProviders((prev) => prev.map((item) => (item.type === p.type ? updated : item)));
    setKeyDrafts((prev) => ({ ...prev, [p.type]: '' }));
    setMessage(locale === 'zh' ? `${p.type} 配置已加密保存` : `${p.type} configuration saved`);
  };

  const handleProbe = async (p: PublicLlmProviderConfig) => {
    setMessage(null);
    setProbingType(p.type);
    try {
      const updated = await window.sshDispatch.probeLlmModels({
        type: p.type,
        apiKey: keyDrafts[p.type] ? keyDrafts[p.type] : undefined,
        baseUrl: p.type === 'deepseek' ? undefined : baseUrlDrafts[p.type]
      });
      setProviders((prev) => prev.map((item) => (item.type === p.type ? updated : item)));
      setKeyDrafts((prev) => ({ ...prev, [p.type]: '' }));
      setMessage(
        locale === 'zh'
          ? `${p.type} 探测成功：发现 ${updated.discoveredModels.length} 个模型`
          : `${p.type} probed: found ${updated.discoveredModels.length} models`
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProbingType(null);
    }
  };

  const handleModelSelect = async (p: PublicLlmProviderConfig, modelId: string) => {
    const updated = await window.sshDispatch.saveLlmProvider({
      type: p.type,
      enabled: p.enabled,
      selectedModel: modelId
    });
    setProviders((prev) => prev.map((item) => (item.type === p.type ? updated : item)));
  };

  const handleSetActive = async (type: LlmProviderType) => {
    const res = await window.sshDispatch.setActiveLlmProvider(type);
    onActiveProviderChanged(res);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 p-3 text-xs text-violet-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4 text-violet-400" />
          <span>
            {locale === 'zh'
              ? '内置 Pi Agent 调度核心 — 选择当前用于算力分析与 Slurm 调度的模型提供商'
              : 'Embedded Pi Agent Harness — Choose the active provider for workload scheduling'}
          </span>
        </div>
        <span className="px-2 py-0.5 rounded bg-violet-500/20 font-mono text-[11px]">
          Active: {activeProvider}
        </span>
      </div>

      {message && (
        <div className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-sky-300">
          {message}
        </div>
      )}

      {providers.map((p) => {
        const isActive = activeProvider === p.type;
        const isDeepSeek = p.type === 'deepseek';
        const selectedMeta = p.discoveredModels.find((m) => m.id === p.selectedModel);

        return (
          <div
            key={p.type}
            className={`rounded-xl border p-4 space-y-3 ${
              isActive
                ? 'border-blue-500/50 bg-[#11192b]'
                : 'border-slate-800 bg-slate-950/60'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-400" />
                <span className="text-sm font-semibold text-white capitalize">
                  {isDeepSeek ? 'DeepSeek (Dedicated 1M)' : p.type === 'openai' ? 'OpenAI / Compatible' : 'Anthropic'}
                </span>
                {isDeepSeek && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-mono">
                    1M Context
                  </span>
                )}
                {p.hasApiKey && (
                  <span className="text-[11px] font-mono text-slate-400">({p.maskedApiKey})</span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleSetActive(p.type)}
                className={`px-3 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                }`}
              >
                {isActive && <CheckCircle2 className="w-3.5 h-3.5" />}
                <span>
                  {isActive
                    ? locale === 'zh' ? '当前调度使用中' : 'Active'
                    : locale === 'zh' ? '设为调度模型' : 'Use for Pi'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">API Key</label>
                <input
                  type="password"
                  value={keyDrafts[p.type] ?? ''}
                  onChange={(e) =>
                    setKeyDrafts((prev) => ({ ...prev, [p.type]: e.target.value }))
                  }
                  placeholder={
                    p.hasApiKey
                      ? locale === 'zh' ? '已保存 (输入新 Key 可覆盖)' : 'Saved (enter to replace)'
                      : 'sk-...'
                  }
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 font-mono text-white"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">
                  {isDeepSeek
                    ? locale === 'zh' ? '公开 Base URL (已内置)' : 'Public Base URL (Built-in)'
                    : 'Base URL'}
                </label>
                <input
                  type="text"
                  disabled={isDeepSeek}
                  value={isDeepSeek ? 'https://api.deepseek.com' : baseUrlDrafts[p.type] ?? p.baseUrl}
                  onChange={(e) =>
                    setBaseUrlDrafts((prev) => ({ ...prev, [p.type]: e.target.value }))
                  }
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 font-mono text-slate-300 disabled:opacity-60"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2 text-xs">
                <select
                  value={p.selectedModel}
                  onChange={(e) => void handleModelSelect(p, e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-white"
                >
                  {p.discoveredModels.length > 0 ? (
                    p.discoveredModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id} ({Math.round(m.contextWindow / 1000)}K ctx)
                      </option>
                    ))
                  ) : (
                    <option value={p.selectedModel}>{p.selectedModel}</option>
                  )}
                </select>
                {selectedMeta && (
                  <span className="text-[11px] font-mono text-slate-400">
                    Context: {selectedMeta.contextWindow.toLocaleString()} tokens
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSave(p)}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                >
                  {locale === 'zh' ? '保存配置' : 'Save'}
                </button>
                <button
                  type="button"
                  disabled={probingType === p.type}
                  onClick={() => void handleProbe(p)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${probingType === p.type ? 'animate-spin' : ''}`} />
                  <span>{locale === 'zh' ? '自动探测模型' : 'Auto-Detect Models'}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
