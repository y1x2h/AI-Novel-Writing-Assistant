import { z } from "zod";
import type { LLMProvider } from "./llm";

/** 走向推演只产出计划材料，永远不会写成正史；分支数量与推演跨度由作者请求约束。 */
export const NARRATIVE_FORECAST_BRANCH_COUNT_MIN = 2;
export const NARRATIVE_FORECAST_BRANCH_COUNT_MAX = 4;
export const NARRATIVE_FORECAST_HORIZON_MIN = 3;
export const NARRATIVE_FORECAST_HORIZON_MAX = 8;

export const narrativeForecastStatusSchema = z.enum(["active", "stale"]);
export type NarrativeForecastStatus = z.infer<typeof narrativeForecastStatusSchema>;

export const narrativeForecastRiskKindSchema = z.enum([
  "canon_conflict",
  "causality",
  "character",
  "pacing",
  "scope",
]);

export type NarrativeForecastRiskKind = z.infer<typeof narrativeForecastRiskKindSchema>;

const forecastTitleSchema = z.string().trim().min(1).max(80);
const forecastTextSchema = z.string().trim().min(1).max(600);
const forecastTextListSchema = z.array(z.string().trim().min(1).max(300)).max(12).default([]);

const forecastChapterSchema = z.preprocess((value) => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const matched = value.match(/-?\d+/u);
    return matched ? Number.parseInt(matched[0], 10) : value;
  }
  return value;
}, z.number().int());

const riskKindAliases: Record<string, NarrativeForecastRiskKind> = {
  canon: "canon_conflict",
  canon_conflict: "canon_conflict",
  canon_violation: "canon_conflict",
  conflict_with_canon: "canon_conflict",
  正史冲突: "canon_conflict",
  设定冲突: "canon_conflict",
  logic: "causality",
  causality: "causality",
  causal_gap: "causality",
  逻辑: "causality",
  因果: "causality",
  character: "character",
  characterization: "character",
  人物: "character",
  人设: "character",
  pacing: "pacing",
  rhythm: "pacing",
  节奏: "pacing",
  scope: "scope",
  length: "scope",
  篇幅: "scope",
  范围: "scope",
};

function normalizeRiskKind(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const key = value.trim().toLowerCase();
  return riskKindAliases[key] ?? riskKindAliases[value.trim()] ?? "causality";
}

export const narrativeForecastRiskSchema = z.object({
  kind: z.preprocess(normalizeRiskKind, narrativeForecastRiskKindSchema),
  description: forecastTextSchema,
});

export type NarrativeForecastRisk = z.infer<typeof narrativeForecastRiskSchema>;

export const narrativeForecastBeatSchema = z.object({
  chapter: forecastChapterSchema,
  summary: forecastTextSchema,
});

export type NarrativeForecastBeat = z.infer<typeof narrativeForecastBeatSchema>;

export const narrativeForecastCharacterDecisionSchema = z.object({
  character: forecastTitleSchema,
  decision: forecastTextSchema,
});

export type NarrativeForecastCharacterDecision = z.infer<typeof narrativeForecastCharacterDecisionSchema>;

export const narrativeForecastProjectedChangesSchema = z.object({
  characters: forecastTextListSchema,
  relationships: forecastTextListSchema,
  world: forecastTextListSchema,
  hooks: forecastTextListSchema,
});

export type NarrativeForecastProjectedChanges = z.infer<typeof narrativeForecastProjectedChangesSchema>;

/** 模型只负责内容判断；branchId 由服务端按请求顺序确定性分配。 */
export const narrativeForecastBranchDraftSchema = z.object({
  title: forecastTitleSchema,
  premise: forecastTextSchema,
  beats: z.array(narrativeForecastBeatSchema).min(1).max(NARRATIVE_FORECAST_HORIZON_MAX),
  characterDecisions: z.array(narrativeForecastCharacterDecisionSchema).max(8).default([]),
  projectedChanges: narrativeForecastProjectedChangesSchema,
  risks: z.array(narrativeForecastRiskSchema).max(8).default([]),
  uncertainties: z.array(forecastTextSchema).max(6).default([]),
  intentRationale: forecastTextSchema,
});

export type NarrativeForecastBranchDraft = z.infer<typeof narrativeForecastBranchDraftSchema>;

export const narrativeForecastModelOutputSchema = z.object({
  branches: z
    .array(narrativeForecastBranchDraftSchema)
    .min(NARRATIVE_FORECAST_BRANCH_COUNT_MIN)
    .max(NARRATIVE_FORECAST_BRANCH_COUNT_MAX),
});

export type NarrativeForecastModelOutput = z.infer<typeof narrativeForecastModelOutputSchema>;

export const narrativeForecastBranchSchema = narrativeForecastBranchDraftSchema.extend({
  branchId: z.string().regex(/^branch-\d+$/u),
});

export type NarrativeForecastBranch = z.infer<typeof narrativeForecastBranchSchema>;

export const narrativeForecastSchema = z.object({
  id: z.string().min(1),
  novelId: z.string().min(1),
  divergence: forecastTextSchema,
  horizon: z.number().int(),
  baseChapter: z.number().int(),
  branchCount: z.number().int(),
  contextFingerprint: z.string().min(1),
  status: narrativeForecastStatusSchema,
  branches: z.array(narrativeForecastBranchSchema),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  createdAt: z.string(),
});

export type NarrativeForecast = z.infer<typeof narrativeForecastSchema>;

export interface GenerateNarrativeForecastRequest {
  novelId: string;
  divergence: string;
  branchCount: number;
  horizon: number;
  baseChapter: number;
  provider?: LLMProvider;
  model?: string;
  temperature?: number;
}
