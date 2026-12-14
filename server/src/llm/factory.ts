import { AppError } from "../middleware/errorHandler";
import {demoModelConnection, demoPublicModelProfile, isDemoSandbox} from "../platform/deployment/demo/config";
import { loadCapability } from "./compatibility";
import {attachLLMCacheRequestPolicy,resolveCacheCapability} from "../platform/llm/cache";
import {attachExecutionSignal,assertLlmExecutionConfiguration,attachLlmExecutionPolicy,resolveScopedTaskOutputTokens,shouldUseProviderDefaultOutputLimit,useLegacyStructuredThinking} from "../platform/llm/execution";
import {
  ALWAYS_THINKING_MODEL_OUTPUT_TOKENS,
  DEFAULT_MODEL_OUTPUT_TOKENS,
  type LLMProvider,
  type ProviderAuthMode,
  type ProviderRequestProtocol,
  type ReasoningEffort,
} from "@ai-novel/shared/types/llm";
import type { LlmOutputBudgetTrace } from "@ai-novel/shared/types/llmUsage";
import type { ModelRouteRequestProtocol } from "@ai-novel/shared/types/novel";
import { ChatOpenAI } from "@langchain/openai";
import { modelFetch } from "../services/settings/modelProxy";
import type { PromptInvocationMeta } from "../prompting/core/promptTypes";
import { secretStore } from "../services/settings/secretStore";
import {
  getProviderExplicitReasoningEffort,
  getProviderRequestProtocol,
  listProviderExplicitReasoningEfforts,
  listProviderRequestProtocols,
  normalizeProviderRequestProtocol,
} from "../services/settings/ProviderProtocolSettingsService";
import { resolveModelTemperature } from "./capabilities";
import { createAnthropicLLM } from "./anthropicClient";
import { attachLLMDebugLogging } from "./debugLogging";
import { attachLLMRequestLimiter } from "./requestLimiter";
import { attachLLMRequestGuard } from "./requestGuard";
import {
  isDeepSeekThinkingModeProvider,
  isGlmAlwaysThinkingModel,
  normalizeOptionalReasoningEffort,
  resolveProviderReasoningBehavior,
  shouldFallBackToRouteModel,
} from "./reasoning";
import {
  resolveStructuredOutputProfile,
  type StructuredExecutionMode,
  type StructuredOutputProfile,
  type StructuredOutputStrategy,
} from "./structuredOutput";
import { attachLLMUsageTracking } from "./compatibility";
import { resolveModel, toStructuredOutputStrategy, type TaskType } from "./modelRouter";
import {
  getProviderEnvApiKey,
  getProviderEnvModel,
  isBuiltInProvider,
  providerRequiresApiKey,
  PROVIDERS,
  resolveProviderBaseUrl,
} from "./providers";

interface LLMOptions {
  model?: string;
  temperature?: number;
  apiKey?: string;
  baseURL?: string;
  authMode?: ProviderAuthMode;
  maxTokens?: number;
  automaticMaxTokens?: number;
  budgetOrigin?: Pick<LlmOutputBudgetTrace, "requestedMaxTokens" | "routeMaxTokens" | "automaticMaxTokens">;
  timeoutMs?: number;
  reasoningEnabled?: boolean;
  reasoningEffort?: ReasoningEffort | null;
  executionMode?: StructuredExecutionMode;
  structuredStrategy?: StructuredOutputStrategy;
  requestProtocol?: ModelRouteRequestProtocol;
  modelKwargs?: Record<string, unknown>;
  fallbackProvider?: LLMProvider;
  taskType?: TaskType;
  promptMeta?: PromptInvocationMeta;
  modelRoute?: string;
  routeDegraded?: boolean;
}

export interface ProviderSecret {
  key?: string;
  model?: string;
  baseURL?: string;
  authMode?: ProviderAuthMode;
  requestProtocol?: ProviderRequestProtocol;
  displayName?: string;
  reasoningEnabled?: boolean;
  reasoningEffort?: ReasoningEffort | null;
  concurrencyLimit?: number | null;
  requestIntervalMs?: number | null;
}

export interface ResolvedLLMClientOptions {
  provider: LLMProvider;
  providerName: string;
  model: string;
  temperature: number;
  apiKey?: string;
  baseURL: string;
  authMode: ProviderAuthMode;
  maxTokens?: number;
  budgetTrace?: LlmOutputBudgetTrace;
  timeoutMs?: number;
  concurrencyLimit: number;
  requestIntervalMs: number;
  reasoningEnabled: boolean;
  reasoningEffort: ReasoningEffort | null;
  modelKwargs?: Record<string, unknown>;
  includeRawResponse: boolean;
  requestProtocol: ProviderRequestProtocol;
  executionMode: StructuredExecutionMode;
  structuredProfile?: StructuredOutputProfile | null;
  structuredStrategy?: StructuredOutputStrategy | null;
  reasoningForcedOff: boolean;
  taskType?: TaskType;
  promptMeta?: PromptInvocationMeta;
  modelRoute?: string;
  routeDegraded?: boolean;
}

const providerSecrets = new Map<LLMProvider, ProviderSecret>();
const RESOLVED_LLM_OPTIONS = Symbol("RESOLVED_LLM_OPTIONS");

type ChatOpenAIWithResolvedOptions = ChatOpenAI & {
  [RESOLVED_LLM_OPTIONS]?: ResolvedLLMClientOptions;
};

function isMissingTableError(error: unknown): boolean {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && (error as { code?: string }).code === "P2021"
  );
}

function normalizeOptionalText(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeOptionalTimeoutMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function normalizeProviderAuthMode(value: unknown): ProviderAuthMode {
  return value === "x-api-key" || value === "none" ? value : "bearer";
}

function normalizeProviderSecret(secret: ProviderSecret): ProviderSecret {
  return {
    key: normalizeOptionalText(secret.key),
    model: normalizeOptionalText(secret.model),
    baseURL: normalizeOptionalText(secret.baseURL),
    authMode: normalizeProviderAuthMode(secret.authMode),
    requestProtocol: secret.requestProtocol ? normalizeProviderRequestProtocol(secret.requestProtocol) : undefined,
    displayName: normalizeOptionalText(secret.displayName),
    reasoningEnabled: secret.reasoningEnabled ?? true,
    reasoningEffort: normalizeOptionalReasoningEffort(secret.reasoningEffort),
    concurrencyLimit: normalizeLimitValue(secret.concurrencyLimit),
    requestIntervalMs: normalizeLimitValue(secret.requestIntervalMs),
  };
}

function normalizeLimitValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function toProviderSecret(item: {
  key?: string | null;
  model?: string | null;
  baseURL?: string | null;
  authMode?: string | null;
  requestProtocol?: ProviderRequestProtocol | null;
  displayName?: string | null;
  reasoningEnabled?: boolean | null;
  reasoningEffort?: string | null;
  concurrencyLimit?: number | null;
  requestIntervalMs?: number | null;
}): ProviderSecret {
  return normalizeProviderSecret({
    key: item.key ?? undefined,
    model: item.model ?? undefined,
    baseURL: item.baseURL ?? undefined,
    authMode: normalizeProviderAuthMode(item.authMode),
    requestProtocol: item.requestProtocol ?? undefined,
    displayName: item.displayName ?? undefined,
    reasoningEnabled: item.reasoningEnabled ?? undefined,
    reasoningEffort: normalizeOptionalReasoningEffort(item.reasoningEffort),
    concurrencyLimit: normalizeLimitValue(item.concurrencyLimit),
    requestIntervalMs: normalizeLimitValue(item.requestIntervalMs),
  });
}

function resolvePersistedProviderReasoningEffort(input: {
  provider: LLMProvider;
  baseURL?: string | null;
  model?: string | null;
  legacyReasoningEffort?: string | null;
  explicitReasoningEffort?: ReasoningEffort | null;
}): ReasoningEffort | null {
  if (isDeepSeekThinkingModeProvider(input.provider, input.baseURL ?? undefined, input.model ?? undefined)) {
    return normalizeOptionalReasoningEffort(input.legacyReasoningEffort);
  }
  return input.explicitReasoningEffort ?? null;
}

export async function loadProviderApiKeys(): Promise<void> {
  try {
    const [keys, protocols, explicitEfforts] = await Promise.all([
      secretStore.listProviders({ onlyActive: true }),
      listProviderRequestProtocols(),
      listProviderExplicitReasoningEfforts(),
    ]);
    providerSecrets.clear();
    for (const item of keys) {
      providerSecrets.set(item.provider as LLMProvider, toProviderSecret({
        ...item,
        requestProtocol: protocols.get(item.provider) ?? null,
        reasoningEffort: resolvePersistedProviderReasoningEffort({
          provider: item.provider as LLMProvider,
          baseURL: item.baseURL,
          model: item.model,
          legacyReasoningEffort: item.reasoningEffort,
          explicitReasoningEffort: explicitEfforts.get(item.provider) ?? null,
        }),
      }));
    }
  } catch (error) {
    if (isMissingTableError(error)) {
      return;
    }
    throw error;
  }
}

export function setProviderSecretCache(provider: LLMProvider, secret: ProviderSecret | null): void {
  if (!secret) {
    providerSecrets.delete(provider);
    return;
  }
  providerSecrets.set(provider, normalizeProviderSecret(secret));
}

async function resolveProviderSecret(provider: LLMProvider): Promise<ProviderSecret | undefined> {
  const cached = providerSecrets.get(provider);
  if (cached) {
    return cached;
  }
  try {
    const [secret, requestProtocol, explicitReasoningEffort] = await Promise.all([
      secretStore.getProvider(provider),
      getProviderRequestProtocol(provider),
      getProviderExplicitReasoningEffort(provider),
    ]);
    if (!secret || !secret.isActive) {
      return undefined;
    }
    const value = toProviderSecret({
      ...secret,
      requestProtocol,
      reasoningEffort: resolvePersistedProviderReasoningEffort({
        provider,
        baseURL: secret.baseURL,
        model: secret.model,
        legacyReasoningEffort: secret.reasoningEffort,
        explicitReasoningEffort,
      }),
    });
    providerSecrets.set(provider, value);
    return value;
  } catch (error) {
    if (isMissingTableError(error)) {
      return undefined;
    }
    throw error;
  }
}

function resolveDemoCapabilityProvider(baseURL: string, fallback: LLMProvider): LLMProvider {
  let host = "";
  try { host = new URL(baseURL).hostname.toLowerCase(); } catch { return fallback; }
  if (/(?:^|\.)api\.deepseek\.com$/.test(host)) return "deepseek";
  if (/(?:^|\.)dashscope\.aliyuncs\.com$/.test(host)) return "qwen";
  if (/(?:^|\.)open\.bigmodel\.cn$/.test(host)) return "glm";
  if (/(?:^|\.)generativelanguage\.googleapis\.com$/.test(host)) return "gemini";
  if (/(?:^|\.)moonshot\.(?:cn|ai)$/.test(host)) return "kimi";
  if (/(?:^|\.)api\.x\.ai$/.test(host)) return "grok";
  return fallback;
}

export async function resolveLLMClientOptions(
  provider?: LLMProvider,
  rawOptions: LLMOptions = {},
): Promise<ResolvedLLMClientOptions> {
  const demo = isDemoSandbox() ? demoModelConnection() : null;
  const options: LLMOptions = { ...rawOptions, ...demo };
  if (demo) provider = demo.provider;
  let resolvedProvider = provider ?? options.fallbackProvider ?? "deepseek";
  let resolvedModel = normalizeOptionalText(options.model);
  let resolvedTemperature: number | undefined = options.temperature;
  let resolvedMaxTokens: number | undefined = options.maxTokens;
  let routeMaxTokens: number | undefined;
  const automaticMaxTokens = options.automaticMaxTokens != null && Number.isSafeInteger(options.automaticMaxTokens)
    ? Math.max(DEFAULT_MODEL_OUTPUT_TOKENS, options.automaticMaxTokens) : DEFAULT_MODEL_OUTPUT_TOKENS;
  let resolvedModelRoute: string | undefined;
  let resolvedRouteDegraded = false;
  let routeReasoningEffort: ReasoningEffort | null = null;

  if (options.taskType) {
    const hasExplicitProvider = provider != null;
    const hasExplicitModel = options.model != null;
    let shouldUseRouteProvider = !hasExplicitProvider && !hasExplicitModel;

    // 强制思考模型（GLM 5.3+）在重型规划类结构化任务上只会持续思考、长时间不产出正文，
    // 会直接导致结构化输出空返回。这里忽略该显式模型覆盖，回落到该任务类型路由配置的模型。
    if (!shouldUseRouteProvider && shouldFallBackToRouteModel({
      taskType: options.taskType,
      promptId: options.promptMeta?.promptId,
      model: normalizeOptionalText(options.model),
    })) {
      shouldUseRouteProvider = true;
      // 显式覆盖通常由上一次按所选模型完成的解析带入，除模型外还夹带了原厂商的密钥与接入地址。
      // 回落到路由模型时必须一并清掉，否则会出现「路由厂商的密钥 + 原厂商的接入地址」这种混搭，
      // 上游会直接返回 401（例如把智谱地址配上 DeepSeek 密钥，报「令牌已过期或验证不正确」）。
      options.model = undefined;
      options.apiKey = undefined;
      options.baseURL = undefined;
      options.authMode = undefined;
      options.requestProtocol = undefined;
    }

    const route = await resolveModel(options.taskType, {
      ...(shouldUseRouteProvider ? {} : { provider: resolvedProvider }),
      ...(options.model != null ? { model: options.model } : {}),
      ...(options.temperature != null ? { temperature: options.temperature } : {}),
      ...(options.maxTokens != null ? { maxTokens: options.maxTokens } : {}),
    });
    if (shouldUseRouteProvider) {
      resolvedProvider = route.provider;
    }
    if (options.model == null && shouldUseRouteProvider) {
      resolvedModel = normalizeOptionalText(route.model);
    }
    if (options.temperature == null) {
      resolvedTemperature = route.temperature;
    }
    routeMaxTokens = route.routeMaxTokens;
    resolvedMaxTokens ??= routeMaxTokens ?? (options.automaticMaxTokens == null ? route.maxTokens : automaticMaxTokens);
    if (options.requestProtocol == null || options.requestProtocol === "auto") {
      if (route.requestProtocol !== "auto") {
        options.requestProtocol = route.requestProtocol;
      }
    }
    if (options.structuredStrategy == null) {
      const routeStructuredStrategy = toStructuredOutputStrategy(route.structuredResponseFormat);
      if (routeStructuredStrategy) {
        options.structuredStrategy = routeStructuredStrategy;
      }
    }
    routeReasoningEffort = route.reasoningEffort ?? null;
    resolvedModelRoute = route.routeKey;
    resolvedRouteDegraded = route.routeDegraded;
  }

  const dbSecret = demo ? undefined : await resolveProviderSecret(resolvedProvider);
  const providerName = isBuiltInProvider(resolvedProvider)
    ? PROVIDERS[resolvedProvider].name
    : dbSecret?.displayName ?? resolvedProvider;
  const apiKey = normalizeOptionalText(options.apiKey)
    ?? dbSecret?.key
    ?? getProviderEnvApiKey(resolvedProvider);

  if (!apiKey && providerRequiresApiKey(resolvedProvider)) {
    throw new AppError(`未配置 ${providerName} 的 API Key，请到「模型与厂商」补充配置。`, 400, { uiMessage: { key: "errors:providerApiKeyMissing", params: { provider: providerName } } });
  }

  const model = resolvedModel
    ?? dbSecret?.model
    ?? getProviderEnvModel(resolvedProvider)
    ?? (isBuiltInProvider(resolvedProvider) ? PROVIDERS[resolvedProvider].defaultModel : undefined);
  if (!model) {
    throw new AppError(`未配置 ${providerName} 的默认模型，请到「模型与厂商」补充配置。`, 400, { uiMessage: { key: "errors:providerModelMissing", params: { provider: providerName } } });
  }

  const baseURL = resolveProviderBaseUrl(
    resolvedProvider,
    options.baseURL ?? dbSecret?.baseURL,
    dbSecret?.baseURL,
  );
  if (!baseURL) {
    throw new AppError(`未配置 ${providerName} 的 API URL，请到「模型与厂商」补充配置。`, 400, { uiMessage: { key: "errors:providerUrlMissing", params: { provider: providerName } } });
  }
  const authMode = normalizeProviderAuthMode(options.authMode ?? dbSecret?.authMode);
  let capabilityBaseURL = baseURL;
  if (demo) {
    try { capabilityBaseURL = demoPublicModelProfile().baseURL; } catch { capabilityBaseURL = baseURL; }
  }
  const capabilityProvider = demo ? resolveDemoCapabilityProvider(capabilityBaseURL, resolvedProvider) : resolvedProvider;

  const capability = await loadCapability({ provider: capabilityProvider, model, baseURL: capabilityBaseURL });
  const temperature = resolveModelTemperature(capabilityProvider, model, resolvedTemperature);
  const timeoutMs = normalizeOptionalTimeoutMs(options.timeoutMs);
  const concurrencyLimit = normalizeLimitValue(dbSecret?.concurrencyLimit);
  const requestIntervalMs = normalizeLimitValue(dbSecret?.requestIntervalMs);
  const providerDefaultProtocol: ProviderRequestProtocol = dbSecret?.requestProtocol
    ?? (demo ? "openai_compatible" : await getProviderRequestProtocol(resolvedProvider));
  const requestProtocol: ProviderRequestProtocol =
    options.requestProtocol === "anthropic"
      ? "anthropic"
      : options.requestProtocol === "openai_responses"
        ? "openai_responses"
        : options.requestProtocol === "openai_compatible"
          ? "openai_compatible"
          : providerDefaultProtocol;
  const structuredStrategy = options.structuredStrategy;
  const executionMode = options.executionMode ?? "plain";
  const structuredProfile = executionMode === "structured"
    ? resolveStructuredOutputProfile({
      provider: capabilityProvider,
      model,
      baseURL: capabilityBaseURL,
      executionMode,
      requestProtocol,
    })
    : null;
  const explicitEffortOverride = options.reasoningEffort !== undefined
    ? normalizeOptionalReasoningEffort(options.reasoningEffort)
    : routeReasoningEffort;
  const requestedReasoningEnabled = options.reasoningEnabled
    ?? (explicitEffortOverride != null ? true : (demo ? false : (dbSecret?.reasoningEnabled ?? true)));
  const requestedReasoningEffort: ReasoningEffort | null = options.reasoningEffort !== undefined
    ? normalizeOptionalReasoningEffort(options.reasoningEffort)
    : routeReasoningEffort ?? normalizeOptionalReasoningEffort(dbSecret?.reasoningEffort);
  const shouldForceDisableReasoning = Boolean(
    structuredProfile
      && structuredProfile.requiresNonThinkingForStructured
      && (structuredProfile.supportsReasoningToggle || explicitEffortOverride == null),
  );
  const modernStructuredThinking = executionMode === "structured" && !useLegacyStructuredThinking();
  const defaultStructuredThinkingOff = modernStructuredThinking
    && options.reasoningEnabled == null
    && explicitEffortOverride == null;
  const reasoningEnabled = !shouldForceDisableReasoning && !defaultStructuredThinkingOff && requestedReasoningEnabled;
  resolvedMaxTokens ??= automaticMaxTokens;
  const origin = options.budgetOrigin ?? {
    requestedMaxTokens: options.maxTokens ?? null,
    routeMaxTokens: routeMaxTokens ?? null,
    automaticMaxTokens: options.maxTokens == null && routeMaxTokens == null ? resolvedMaxTokens ?? null : null,
  };
  const frozenMaxTokens = resolveScopedTaskOutputTokens(resolvedProvider, model, resolvedModelRoute ?? options.taskType, undefined);
  const providerSetsLimit = await shouldUseProviderDefaultOutputLimit({ demo: Boolean(demo), requestProtocol, frozenMaxTokens });
  const automaticTextBudget = origin.automaticMaxTokens
    ?? (origin.requestedMaxTokens == null && resolvedModelRoute === "writer" ? origin.routeMaxTokens : null);
  const reasoningReserveTokens = capability.reasoningRequired && automaticTextBudget != null && frozenMaxTokens == null
    ? DEFAULT_MODEL_OUTPUT_TOKENS / 2 : 0;
  let effectiveMaxTokens = frozenMaxTokens ?? Math.max(resolvedMaxTokens, (automaticTextBudget ?? 0) + reasoningReserveTokens);
  let source: LlmOutputBudgetTrace["source"] = frozenMaxTokens != null ? "frozen"
    : origin.requestedMaxTokens != null ? "task" : origin.routeMaxTokens != null ? "route" : "automatic";
  if (capability.maxOutputTokens != null) {
    const beforeEndpoint = frozenMaxTokens ?? origin.requestedMaxTokens ?? origin.routeMaxTokens
      ?? (automaticTextBudget == null ? effectiveMaxTokens : automaticTextBudget + reasoningReserveTokens);
    effectiveMaxTokens = Math.min(effectiveMaxTokens, capability.maxOutputTokens);
    if (beforeEndpoint > capability.maxOutputTokens) source = "endpoint";
  }
  const baseModelKwargs = options.modelKwargs ?? {};
  const reasoningBehavior = resolveProviderReasoningBehavior({
    provider: capabilityProvider,
    baseURL: capabilityBaseURL,
    model,
    reasoningEnabled,
    reasoningEffort: requestedReasoningEffort,
    minimizeRequiredThinking: modernStructuredThinking && !reasoningEnabled,
    requestProtocol,
  });
  // 强制思考模型无法关闭思考，思考 token 会先占满同一次输出额度并让正文为空。
  // 这些模型在任务未配置额度时按常规默认值请求，必须抬到思考可用后仍能产出正文的下限。
  if (isGlmAlwaysThinkingModel(model) && reasoningBehavior.reasoningEnabled) {
    effectiveMaxTokens = Math.max(effectiveMaxTokens ?? 0, ALWAYS_THINKING_MODEL_OUTPUT_TOKENS);
  }
  const effectiveReasoningEnabled = reasoningBehavior.reasoningEnabled || (modernStructuredThinking && capability.reasoningRequired === true);
  const modelKwargs = {
    ...(reasoningBehavior.modelKwargs ?? {}),
    ...baseModelKwargs,
  };
  if (providerSetsLimit) {
    delete modelKwargs.max_tokens;
    delete modelKwargs.max_completion_tokens;
    delete modelKwargs.max_output_tokens;
  }

  return {
    provider: resolvedProvider,
    providerName,
    model,
    temperature,
    apiKey,
    baseURL,
    authMode,
    maxTokens: providerSetsLimit ? undefined : effectiveMaxTokens,
    budgetTrace: {
      ...origin,
      source: providerSetsLimit ? "provider" : source,
      endpointMaxTokens: capability.maxOutputTokens ?? null,
      frozenMaxTokens: frozenMaxTokens ?? null,
      structuredMaxTokens: null,
      ...(!providerSetsLimit && reasoningReserveTokens > 0 ? {reasoningReserveTokens: Math.min(reasoningReserveTokens,
        Math.max(0, effectiveMaxTokens - (automaticTextBudget ?? 0)))} : {}),
      finalMaxTokens: providerSetsLimit ? null : effectiveMaxTokens,
    },
    timeoutMs,
    concurrencyLimit,
    requestIntervalMs,
    reasoningEnabled: effectiveReasoningEnabled,
    reasoningEffort: reasoningBehavior.reasoningEffort,
    modelKwargs: Object.keys(modelKwargs).length > 0 ? modelKwargs : undefined,
    includeRawResponse: reasoningBehavior.includeRawResponse,
    requestProtocol,
    executionMode,
    structuredProfile,
    structuredStrategy: structuredStrategy ?? null,
    reasoningForcedOff: requestedReasoningEnabled && !effectiveReasoningEnabled,
    taskType: options.taskType,
    promptMeta: options.promptMeta,
    modelRoute: resolvedModelRoute,
    routeDegraded: resolvedRouteDegraded,
  };
}

export function buildOpenAICompatibleDefaultHeaders(
  authMode: ProviderAuthMode,
  apiKey?: string,
): Record<string, string | null> | undefined {
  if (authMode === "bearer") {
    return undefined;
  }
  return {
    Authorization: null,
    ...(authMode === "x-api-key" && apiKey ? { "x-api-key": apiKey } : {}),
  };
}

export function createLLMFromResolvedOptions(resolved: ResolvedLLMClientOptions): ChatOpenAI {
  if (isDemoSandbox()) resolved = {...resolved, ...demoModelConnection()};
  assertLlmExecutionConfiguration(resolved);
  const llm = resolved.requestProtocol === "anthropic"
    ? createAnthropicLLM({
      apiKey: resolved.apiKey,
      model: resolved.model,
      baseURL: resolved.baseURL,
      temperature: resolved.temperature,
      maxTokens: resolved.maxTokens,
      timeoutMs: resolved.timeoutMs,
    }) as ChatOpenAI
    : new ChatOpenAI({
      apiKey: resolved.apiKey ?? "ollama",
      model: resolved.model,
      modelName: resolved.model,
      temperature: resolved.temperature,
      maxTokens: resolved.maxTokens,
      timeout: resolved.timeoutMs,
      maxRetries: 0,
      ...(resolved.requestProtocol === "openai_responses" ? { useResponsesApi: true } : {}),
      modelKwargs: resolved.modelKwargs,
      __includeRawResponse: resolved.includeRawResponse,
      configuration: {
        baseURL: resolved.baseURL,
        fetch: modelFetch,
        defaultHeaders: buildOpenAICompatibleDefaultHeaders(resolved.authMode, resolved.apiKey),
      },
    });
  const meta = {
    provider: resolved.provider,
    model: resolved.model,
    temperature: resolved.temperature,
    maxTokens: resolved.maxTokens,
    budgetTrace: resolved.budgetTrace,
    timeoutMs: resolved.timeoutMs,
    taskType: resolved.taskType,
    modelRoute: resolved.modelRoute,
    routeDegraded: resolved.routeDegraded,
    baseURL: resolved.baseURL,
    requestProtocol: resolved.requestProtocol,
    structuredMode: resolved.structuredStrategy,
    promptMeta: resolved.promptMeta,
  };
  const cacheAware=attachLLMCacheRequestPolicy(llm,resolveCacheCapability({model:resolved.model,baseURL:resolved.baseURL,protocol:resolved.requestProtocol==="anthropic"?"anthropic":"openai-compatible"}));
  const decorated = attachLLMDebugLogging(attachLLMUsageTracking(attachLLMRequestGuard(cacheAware, meta), meta, [resolved.apiKey ?? ""]), meta);
  const limited = attachLLMRequestLimiter(decorated, {
    provider: resolved.provider,
    model: resolved.model,
    concurrencyLimit: resolved.concurrencyLimit,
    requestIntervalMs: resolved.requestIntervalMs,
  });
  (limited as ChatOpenAIWithResolvedOptions)[RESOLVED_LLM_OPTIONS] = resolved;
  return attachLlmExecutionPolicy(attachExecutionSignal(limited),resolved);
}

export async function getLLM(provider?: LLMProvider, options: LLMOptions = {}): Promise<ChatOpenAI> {
  const resolved = await resolveLLMClientOptions(provider, options);
  return createLLMFromResolvedOptions(resolved);
}

export function getResolvedLLMClientOptionsFromInstance(llm: ChatOpenAI): ResolvedLLMClientOptions | undefined {
  return (llm as ChatOpenAIWithResolvedOptions)[RESOLVED_LLM_OPTIONS];
}
