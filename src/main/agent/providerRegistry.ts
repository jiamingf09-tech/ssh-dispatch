import type {
  Model,
  MutableModels,
  Api
} from '@earendil-works/pi-ai';
import type { LlmModelInfo, LlmProviderConfig, LlmProviderType } from '../../shared/types';

export const DEEPSEEK_PUBLIC_BASE_URL = 'https://api.deepseek.com';
export const DEEPSEEK_CONTEXT_WINDOW = 1_000_000;

export function normalizeBaseUrl(raw: string, fallback: string): string {
  const trimmed = (raw || fallback).trim().replace(/\/+$/, '');
  return trimmed || fallback;
}

export function inferContextWindow(
  providerType: LlmProviderType,
  modelId: string,
  apiReported?: number
): number {
  // DeepSeek models always use 1M context window
  if (providerType === 'deepseek') {
    return DEEPSEEK_CONTEXT_WINDOW;
  }

  if (typeof apiReported === 'number' && apiReported >= 4096) {
    return apiReported;
  }

  const id = modelId.toLowerCase();
  if (providerType === 'anthropic') {
    if (id.includes('claude')) return 200_000;
    return 200_000;
  }

  // OpenAI & compatible models: do NOT blindly assume 1M!
  if (id.includes('gpt-4.1')) return 1_047_576;
  if (id.includes('gpt-5') || id.includes('o3') || id.includes('o4-mini') || id.includes('o1')) {
    return 200_000;
  }
  if (id.includes('gpt-4o') || id.includes('gpt-4-turbo')) return 128_000;
  if (id.includes('gpt-4')) return 8_192;
  if (id.includes('gpt-3.5')) return 16_385;
  if (id.includes('gemini-2.5') || id.includes('gemini-1.5')) return 1_000_000;
  if (id.includes('qwen') || id.includes('llama')) return 128_000;
  return 128_000;
}

interface RawRemoteModel {
  id: string;
  display_name?: string;
  name?: string;
  context_length?: number;
  max_model_len?: number;
  context_window?: number;
  max_tokens?: number;
}

export async function probeProviderModels(
  config: Pick<LlmProviderConfig, 'type' | 'apiKey' | 'baseUrl'>
): Promise<LlmModelInfo[]> {
  if (!config.apiKey.trim()) {
    throw new Error('API Key is required to probe models');
  }

  if (config.type === 'deepseek') {
    // DeepSeek public endpoint: key-only UX
    const baseUrl = DEEPSEEK_PUBLIC_BASE_URL;
    const res = await fetch(`${baseUrl}/models`, {
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`DeepSeek probe failed (HTTP ${res.status}): ${body || res.statusText}`);
    }
    const json = (await res.json()) as { data?: RawRemoteModel[] };
    const rawList = Array.isArray(json.data) ? json.data : [];
    const mapped: LlmModelInfo[] = rawList.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      contextWindow: DEEPSEEK_CONTEXT_WINDOW,
      maxOutputTokens: m.max_tokens ?? 384_000,
      providerType: 'deepseek'
    }));
    if (mapped.length === 0) {
      return [
        {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          contextWindow: DEEPSEEK_CONTEXT_WINDOW,
          maxOutputTokens: 384_000,
          providerType: 'deepseek'
        },
        {
          id: 'deepseek-reasoner',
          name: 'DeepSeek Reasoner',
          contextWindow: DEEPSEEK_CONTEXT_WINDOW,
          maxOutputTokens: 384_000,
          providerType: 'deepseek'
        }
      ];
    }
    return mapped;
  }

  if (config.type === 'anthropic') {
    const base = normalizeBaseUrl(config.baseUrl, 'https://api.anthropic.com');
    const modelsUrl = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
    const res = await fetch(modelsUrl, {
      headers: {
        'x-api-key': config.apiKey.trim(),
        'anthropic-version': '2023-06-01',
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Anthropic probe failed (HTTP ${res.status}): ${body || res.statusText}`);
    }
    const json = (await res.json()) as { data?: RawRemoteModel[] };
    const rawList = Array.isArray(json.data) ? json.data : [];
    return rawList.map((m) => ({
      id: m.id,
      name: m.display_name || m.name || m.id,
      contextWindow: inferContextWindow(
        'anthropic',
        m.id,
        m.context_window ?? m.context_length ?? m.max_model_len
      ),
      maxOutputTokens: m.max_tokens ?? 16_384,
      providerType: 'anthropic'
    }));
  }

  // OpenAI or custom OpenAI-compatible baseUrl
  const base = normalizeBaseUrl(config.baseUrl, 'https://api.openai.com/v1');
  const modelsUrl = base.endsWith('/v1') || base.includes('/v1/') ? `${base}/models` : `${base}/v1/models`;
  const res = await fetch(modelsUrl, {
    headers: {
      Authorization: `Bearer ${config.apiKey.trim()}`,
      Accept: 'application/json'
    }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenAI probe failed (HTTP ${res.status}): ${body || res.statusText}`);
  }
  const json = (await res.json()) as { data?: RawRemoteModel[] };
  const rawList = Array.isArray(json.data) ? json.data : [];
  return rawList
    .filter((m) => typeof m.id === 'string' && !m.id.startsWith('text-embedding'))
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      contextWindow: inferContextWindow(
        'openai',
        m.id,
        m.context_window ?? m.context_length ?? m.max_model_len
      ),
      maxOutputTokens: m.max_tokens ?? 16_384,
      providerType: 'openai'
    }));
}

export async function buildPiModelsRuntime(config: LlmProviderConfig): Promise<{
  models: MutableModels;
  model: Model<Api>;
}> {
  const [{ createModels, createProvider }, openaiCompletions, anthropicMessages] =
    await Promise.all([
      import('@earendil-works/pi-ai'),
      import('@earendil-works/pi-ai/api/openai-completions'),
      import('@earendil-works/pi-ai/api/anthropic-messages')
    ]);
  const models = createModels();
  const modelId =
    config.selectedModel ||
    (config.type === 'deepseek'
      ? 'deepseek-chat'
      : config.type === 'anthropic'
        ? 'claude-sonnet-4-20250514'
        : 'gpt-4o');

  const discovered = config.discoveredModels.find((m) => m.id === modelId);
  const contextWindow =
    config.type === 'deepseek'
      ? DEEPSEEK_CONTEXT_WINDOW
      : discovered?.contextWindow ?? inferContextWindow(config.type, modelId);

  const maxTokens =
    discovered?.maxOutputTokens ?? (config.type === 'deepseek' ? 32_768 : 8_192);

  if (config.type === 'anthropic') {
    const base = normalizeBaseUrl(config.baseUrl, 'https://api.anthropic.com').replace(/\/v1$/, '');
    const model: Model<'anthropic-messages'> = {
      id: modelId,
      name: discovered?.name || modelId,
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl: base,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow,
      maxTokens
    };

    const provider = createProvider<'anthropic-messages'>({
      id: 'anthropic',
      name: 'Anthropic',
      baseUrl: base,
      auth: {
        apiKey: {
          name: 'Anthropic API Key',
          login: async () => ({ type: 'api_key', key: config.apiKey }),
          resolve: async () => ({ auth: { apiKey: config.apiKey }, source: 'vault' })
        }
      },
      models: [model],
      api: {
        stream: anthropicMessages.stream,
        streamSimple: anthropicMessages.streamSimple
      }
    });
    models.setProvider(provider);
    return { models, model };
  }

  // OpenAI-compatible (OpenAI + custom baseUrl OR DeepSeek public endpoint)
  const baseUrl =
    config.type === 'deepseek'
      ? DEEPSEEK_PUBLIC_BASE_URL
      : normalizeBaseUrl(config.baseUrl, 'https://api.openai.com/v1');

  const model: Model<'openai-completions'> = {
    id: modelId,
    name: discovered?.name || modelId,
    api: 'openai-completions',
    provider: config.type,
    baseUrl,
    reasoning: config.type === 'deepseek' && modelId.includes('reasoner'),
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens
  };

  const provider = createProvider<'openai-completions'>({
    id: config.type,
    name: config.type === 'deepseek' ? 'DeepSeek' : 'OpenAI',
    baseUrl,
    auth: {
      apiKey: {
        name: `${config.type} API Key`,
        login: async () => ({ type: 'api_key', key: config.apiKey }),
        resolve: async () => ({ auth: { apiKey: config.apiKey }, source: 'vault' })
      }
    },
    models: [model],
    api: {
      stream: openaiCompletions.stream,
      streamSimple: openaiCompletions.streamSimple
    }
  });
  models.setProvider(provider);
  return { models, model };
}
