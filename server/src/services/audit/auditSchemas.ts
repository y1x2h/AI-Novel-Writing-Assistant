import { z } from "zod";
import type { QualityScore, ReviewIssue, AuditType } from "@ai-novel/shared/types/novel";

const qualityScorePartialSchema = z.object({
  coherence: z.number().min(0).max(100).optional(),
  repetition: z.number().min(0).max(100).optional(),
  pacing: z.number().min(0).max(100).optional(),
  voice: z.number().min(0).max(100).optional(),
  engagement: z.number().min(0).max(100).optional(),
  overall: z.number().min(0).max(100).optional(),
});

function normalizeReviewIssueCategory(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "plot") {
    return "logic";
  }
  return normalized;
}

const REVIEW_ISSUE_DISPOSITION_ALIASES: Record<string, ReviewIssue["disposition"]> = {
  blocking: "blocking",
  must_fix: "blocking",
  required: "blocking",
  advisory: "advisory",
  should_fix: "advisory",
  suggested: "advisory",
  suggestion: "advisory",
  observation: "observation",
  note: "observation",
  info: "observation",
  optional: "observation",
};

const REVIEW_ISSUE_RULE_BASIS_ALIASES: Record<string, ReviewIssue["ruleBasis"]> = {
  chapter_mission: "chapter_mission",
  mission: "chapter_mission",
  structure_obligation: "structure_obligation",
  obligation: "structure_obligation",
  world_rule: "world_rule",
  world: "world_rule",
  reader_experience: "reader_experience",
  reader: "reader_experience",
  prose_quality: "prose_quality",
  prose: "prose_quality",
  style: "prose_quality",
  continuity: "continuity",
  consistency: "continuity",
  author_taste: "author_taste",
  taste: "author_taste",
  preference: "author_taste",
};

function normalizeReviewIssueDisposition(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const key = value.trim().toLowerCase().replace(/[\s-]+/gu, "_");
  return REVIEW_ISSUE_DISPOSITION_ALIASES[key] ?? key;
}

function normalizeReviewIssueRuleBasis(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const key = value.trim().toLowerCase().replace(/[\s-]+/gu, "_");
  return REVIEW_ISSUE_RULE_BASIS_ALIASES[key] ?? key;
}

function normalizeOptionalText(value: unknown): unknown {
  return typeof value === "string" && !value.trim() ? undefined : value;
}

export const reviewIssueSchema = z.object({
  severity: z.enum(["low", "medium", "high", "critical"]),
  category: z.preprocess(
    normalizeReviewIssueCategory,
    z.enum(["coherence", "repetition", "pacing", "voice", "engagement", "logic"]),
  ),
  evidence: z.string().trim().min(1),
  fixSuggestion: z.string().trim().min(1),
  disposition: z.preprocess(
    normalizeReviewIssueDisposition,
    z.enum(["blocking", "advisory", "observation"]).optional(),
  ),
  quote: z.preprocess(normalizeOptionalText, z.string().trim().min(1).optional()),
  ruleBasis: z.preprocess(
    normalizeReviewIssueRuleBasis,
    z.enum(["chapter_mission", "structure_obligation", "world_rule", "reader_experience", "prose_quality", "continuity", "author_taste"]).optional(),
  ),
});

const auditIssueOutputSchema = z.object({
  severity: z.enum(["low", "medium", "high", "critical"]),
  code: z.string().trim().min(1),
  description: z.string().trim().min(1),
  evidence: z.string().trim().min(1),
  fixSuggestion: z.string().trim().min(1),
});

const auditReportOutputSchema = z.object({
  auditType: z.enum(["continuity", "character", "plot", "mode_fit"]).transform((v) => v as AuditType),
  overallScore: z.number().min(0).max(100).optional(),
  summary: z.string().trim().optional(),
  issues: z.array(auditIssueOutputSchema).optional().default([]),
});

// 用于 AuditService / NovelCoreService review 两处：严格校验 LLM 输出可通过性。
export const fullAuditOutputSchema = z.object({
  score: qualityScorePartialSchema.optional(),
  issues: z.array(reviewIssueSchema).optional().default([]),
  auditReports: z.array(auditReportOutputSchema).optional().default([]),
});

export const lightAuditOutputSchema = z.object({
  score: qualityScorePartialSchema.optional(),
  summary: z.string().trim().optional(),
  issues: z.array(reviewIssueSchema).optional().default([]),
  continueRecommendation: z.enum(["continue", "suggest_repair", "full_audit"]).default("continue"),
  shouldRunFullAudit: z.boolean().default(false),
  triggerReasons: z.array(z.string().trim().min(1)).default([]),
});

export type FullAuditOutput = z.infer<typeof fullAuditOutputSchema>;
export type LightAuditOutput = z.infer<typeof lightAuditOutputSchema>;
export type ReviewOutput = FullAuditOutput;

