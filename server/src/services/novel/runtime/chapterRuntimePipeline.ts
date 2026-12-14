import type { ChapterRuntimePackage, GenerationContextPackage } from "@ai-novel/shared/types/chapterRuntime";
import type { ContentProvenance } from "@ai-novel/shared/types/canonicalState";
import type { DirectorChapterBudgetStage } from "@ai-novel/shared/types/director/chapterBudget";
import type { LLMProvider } from "@ai-novel/shared/types/llm";
import type { QualityScore, ReviewIssue } from "@ai-novel/shared/types/novel";
import type { StyleRewriteBaseline, StyleRewriteGuard } from "@ai-novel/shared/types/styleEngine";
import type { ChapterRuntimeRequestInput } from "./chapterRuntimeSchema";
import type { ChapterAcceptanceAssessmentResult } from "./ChapterAcceptanceAssessmentService";
import { currentChapterReviewRetryBudget, type ChapterReviewRetrySummary } from "./acceptance";
import {
  ChapterArtifactSyncBoundaryError,
  type ChapterArtifactSyncResult,
} from "./artifactSync/ChapterArtifactSyncResult";
import { detectForbiddenStyleEntities } from "../../styleEngine/styleGenerationSanitizer";
import {
  assertChapterContentNotEmpty,
  isChapterEmptyContentError,
  type ChapterEmptyContentError,
} from "./chapterEmptyContentError";
import type {
  ChapterPipelineRouteId,
  ChapterRouteProfile,
  ChapterStageModule,
  ChapterStageTraceEntry,
} from "./pipeline";
import { runChapterRepairText } from "./repair/chapterRepairRuntime";
import { shouldAttemptAutomaticRepair } from "./repair/ChapterRepairEligibility";
import type { ChapterRepairCircuitBreaker } from "./repair/ChapterRepairCircuitBreaker";
import { detectNewSevereProseFindings } from "./proseQuality";
import { ChapterPatchRepairFailedError } from "../chapterPatchRepairService";
import {
  selectChapterRepairCandidate,
  type ChapterRepairSelectionRecord,
} from "./selection/ChapterRepairCandidateSelection";

// Keep a small headroom before each internal AI call so the outer usage counter
// can stop the pipeline before a large next response crosses the chapter limit.
const DIRECTOR_CHAPTER_PREFLIGHT_RESERVE_TOKENS = 16_000;

export type { ChapterRepairSelectionRecord } from "./selection/ChapterRepairCandidateSelection";
export type {
  ChapterPipelineRouteId,
  ChapterRouteProfile,
  ChapterStageModule,
  ChapterStageTraceEntry,
} from "./pipeline";

export interface PipelineRuntimeHooks {
  onCheckCancelled?: () => Promise<void>;
  /** Check the chapter budget before an internal AI step starts. */
  onCheckBudget?: (reserveTokens?: number, stage?: DirectorChapterBudgetStage) => Promise<void>;
  onStageChange?: (stage: "generating_chapters" | "reviewing" | "repairing") => Promise<void>;
  onEmptyContent?: (event: PipelineEmptyContentEvent) => Promise<void>;
  onRetryConsumed?: (kind: "quality_repair") => Promise<void | boolean>;
}

export interface PipelineEmptyContentEvent {
  attempt: number;
  willRetry: boolean;
  error: ChapterEmptyContentError;
  contentLength: number;
  rawContentLength: number;
}

export interface PipelineRuntimeInput extends ChapterRuntimeRequestInput {
  /** Internal production policy, selected only by the V2 job owner. */
  artifactSyncPolicy?: "director_v2";
  directorRunId?: string;
  finalizedResultScope?: string;
  maxRetries?: number;
  autoReview?: boolean;
  autoRepair?: boolean;
  qualityThreshold?: number;
  repairMode?: "detect_only" | "light_repair" | "heavy_repair" | "continuity_only" | "character_only" | "ending_only";
  /** Optional declarative route profile ID (defaults to fast_draft when executionCostMode=fast, else standard). */
  routeId?: ChapterPipelineRouteId;
  /** Optional explicit route profile definition for custom stage sequences or before/after extension hooks. */
  routeProfile?: ChapterRouteProfile;
  /** Optional custom stage modules registered for this pipeline invocation. */
  customStages?: readonly ChapterStageModule[];
}

/**
 * 质量债务根因归因数据，在章节以 defer_and_continue 结束时收集。
 * 用于 analyze_quality_debt_attribution 工具聚合根因占比。
 */
export interface QualityDebtAttribution {
  /** 本章实际发起的自动修复次数；修复返回可恢复失败也计入。 */
  repairAttemptsUsed: number;
  /** 本次章节执行允许的自动修复次数，当前合同只允许 0 或 1。 */
  repairAttemptsAllowed: number;
  /** 首次验收失败的 issue code 列表（来自 runtimePackage.audit.openIssues） */
  firstFailureIssueCodes: string[];
  /** 二次验收失败的 issue code 列表（修复后再次失败时才有值） */
  secondFailureIssueCodes: string[];
  /** 首次失败的 failureClassification.code（判定根因 D） */
  firstFailureClassificationCode: string | null;
  /** 历史 patch 锚点失配兼容字段；当前运行固定为 false。 */
  patchAnchorFailed: boolean;
  /** 首次与二次的 openIssue codes 完全一致（判定根因 A：义务未传达给修复器） */
  sameObligationRepeated: boolean;
  /** firstFailureClassificationCode === "draft_obligation_unmet" → 义务不可达（判定根因 D） */
  planMisaligned: boolean;
  /** 首次为 length 类 issue、二次为 content 类（判定根因 E：签名漂移） */
  lengthVsContentDrift: boolean;
  /** 首次失败缺失的义务种类（来自 obligationCoverage.missing[].kind） */
  missingObligationKinds: string[];
  /** 触发熔断的 code 集合：与上一轮未解决记录完全一致，说明自动修复已证明修不动这批问题。 */
  repeatedUnresolvedCodes: string[];
}

export interface PipelineRuntimeResult {
  reviewRetries?: ChapterReviewRetrySummary;
  reviewExecuted: boolean;
  pass: boolean;
  score: QualityScore;
  issues: ReviewIssue[];
  runtimePackage: ChapterRuntimePackage | null;
  retryCountUsed: number;
  recoverableRepairFailure?: PipelineRecoverableRepairFailure | null;
  repairSelection?: ChapterRepairSelectionRecord | null;
  artifactSyncResult?: ChapterArtifactSyncResult | null;
  /** 仅在章节最终未通过时填充，供 defer_and_continue 路径记录根因 */
  qualityDebtAttribution?: QualityDebtAttribution | null;
  /** 执行本次单章生产所使用的路线 ID（供扩展路线追踪与排障） */
  routeId?: ChapterPipelineRouteId;
  /** 各阶段实际执行/跳过轨迹（供观测与插件扩展验证） */
  stageTrace?: readonly ChapterStageTraceEntry[];
}

export interface FinalizedRuntimeResult {
  finalContent: string;
  runtimePackage: ChapterRuntimePackage;
  needsRepair: boolean;
  acceptanceResult?: ChapterAcceptanceAssessmentResult;
  acceptancePersistenceDeferred?: boolean;
}

export interface PipelineRecoverableRepairFailure {
  chapterId: string;
  message: string;
  repairMode: NonNullable<PipelineRuntimeInput["repairMode"]>;
  failureTypes: string[];
  occurredAt: string;
}

export interface AssembledRuntimeChapter {
  novel: { id: string; title: string };
  chapter: { id: string; title: string; order: number; content: string | null; expectation: string | null };
  contextPackage: GenerationContextPackage;
}

export interface InitialAcceptanceFingerprintInput {
  novelId: string;
  chapterId: string;
  request: ChapterRuntimeRequestInput;
  contextPackage: GenerationContextPackage;
  content: string;
  repairReviewBaseline?: Pick<ChapterAcceptanceAssessmentResult["assessment"],
    "blockingIssues" | "missingObligations" | "repairDirectives">;
  styleRewriteBaseline?: StyleRewriteBaseline;
}

export interface RunPipelineChapterDeps {
  loadFinalizedChapterResult?: (novelId: string, chapterId: string) => Promise<{ content: string; result: PipelineRuntimeResult } | null>;
  persistFinalizedChapterResult?: (novelId: string, chapterId: string, content: string, result: PipelineRuntimeResult) => Promise<void>;
  loadDraftCheckpoint?: (
    novelId: string,
    chapterId: string,
    baselineContentHash: string,
  ) => Promise<{ content: string; lengthControl?: ChapterRuntimePackage["lengthControl"] } | null>;
  saveDraftCheckpoint?: (
    novelId: string,
    chapterId: string,
    baselineContentHash: string,
    payload: { content: string; lengthControl?: ChapterRuntimePackage["lengthControl"] },
  ) => Promise<void>;
  loadInitialAcceptanceCheckpoint?: (
    novelId: string,
    chapterId: string,
    content: string,
    contextFingerprint?: string,
  ) => Promise<FinalizedRuntimeResult | null>;
  saveInitialAcceptanceCheckpoint?: (
    novelId: string,
    chapterId: string,
    content: string,
    evaluation: FinalizedRuntimeResult,
    contextFingerprint?: string,
  ) => Promise<void>;
  /**
   * Acceptance cache identity for the initial checkpoint. Supplying it keeps
   * cached verdicts tied to the exact acceptance call, including the prompt
   * revision and the router-resolved model.
   */
  buildInitialAcceptanceFingerprint?: (
    input: InitialAcceptanceFingerprintInput,
  ) => Promise<string | null>;
  validateRequest: (input: ChapterRuntimeRequestInput) => ChapterRuntimeRequestInput;
  ensureNovelCharacters: (novelId: string, actionName: string, minCount?: number) => Promise<void>;
  assemble: (novelId: string, chapterId: string, request: ChapterRuntimeRequestInput) => Promise<AssembledRuntimeChapter>;
  generateDraftFromWriter: (input: {
    novelId: string;
    chapterId: string;
    request: ChapterRuntimeRequestInput;
    assembled: AssembledRuntimeChapter;
    expectedContentHash?: string | null;
  }) => Promise<{
    content: string;
    lengthControl?: ChapterRuntimePackage["lengthControl"];
    artifactsAlreadySynced?: boolean;
  }>;
  saveDraftAndArtifacts: (
    novelId: string,
    chapterId: string,
    content: string,
    generationState: "drafted" | "repaired",
    options?: {
      scheduleBackgroundSync?: boolean;
      artifactSyncMode?: PipelineRuntimeInput["artifactSyncMode"];
      syncArtifacts?: boolean;
      expectedContentHash?: string | null;
      expectedUpdatedAt?: Date | string | null;
    },
  ) => Promise<void>;
  syncFinalChapterArtifacts: (
    novelId: string,
    chapterId: string,
    content: string,
    options?: {
      artifactSyncMode?: PipelineRuntimeInput["artifactSyncMode"];
      contentProvenance?: ContentProvenance;
      artifactSyncPolicy?: "director_v2";
    },
  ) => Promise<ChapterArtifactSyncResult>;
  finalizeChapterContent: (input: {
    novelId: string;
    chapterId: string;
    request: ChapterRuntimeRequestInput;
    contextPackage: GenerationContextPackage;
    content: string;
    repairReviewBaseline?: Pick<ChapterAcceptanceAssessmentResult["assessment"],
      "blockingIssues" | "missingObligations" | "repairDirectives">;
    styleRewriteBaseline?: StyleRewriteBaseline;
    lengthControl?: ChapterRuntimePackage["lengthControl"];
    runId: string | null;
    startMs: number | null;
    assertExecutionOwnership?: () => Promise<void>;
  }) => Promise<FinalizedRuntimeResult>;
  commitFinalizedChapterContent: (input: {
    novelId: string;
    chapterId: string;
    request: ChapterRuntimeRequestInput;
    contextPackage: GenerationContextPackage;
    evaluation: FinalizedRuntimeResult;
    assertExecutionOwnership?: () => Promise<void>;
  }) => Promise<void>;
  markChapterGenerationState: (
    chapterId: string,
    generationState: "reviewed" | "approved",
  ) => Promise<void>;
  markChapterNeedsRepair: (chapterId: string) => Promise<void>;
  /** 可选：章节级修复熔断记录。未提供时不做跨轮次熔断，保持旧调用与测试行为。 */
  repairCircuitBreaker?: ChapterRepairCircuitBreaker;
}

const QUALITY_THRESHOLD = { coherence: 80, repetition: 75, engagement: 75 };
// Pipeline execution owns the single automatic retry budget. Keeping the
// writer attempt at zero avoids stacking a hidden empty-content retry on top.
const EMPTY_CONTENT_GENERATION_RETRY_LIMIT = 0;
const NON_PATCHABLE_REVIEW_ISSUE_CODES = new Set(["acceptance_gate_unavailable", "style_review_unavailable"]);

/** 不可补丁化的 code 只作为风险标签与债务提示，不参与修复输入、blocking 判定与熔断签名。 */
function isPatchableReviewIssueCode(code: unknown): boolean {
  return typeof code === "string" && !NON_PATCHABLE_REVIEW_ISSUE_CODES.has(code);
}

/** 归一化 issue code 集合：去空、去重、排序，用于跨轮次比对与归因。 */
function normalizeIssueCodes(codes: string[]): string[] {
  return [...new Set(codes.map((code) => code.trim()).filter((code) => code.length > 0))].sort();
}

const AUDIT_CATEGORY_MAP: Record<"continuity" | "character" | "plot" | "mode_fit", ReviewIssue["category"]> = {
  continuity: "coherence",
  character: "logic",
  plot: "pacing",
  mode_fit: "coherence",
};

export async function runPipelineChapterWithRuntime(
  deps: RunPipelineChapterDeps,
  novelId: string,
  chapterId: string,
  options: PipelineRuntimeInput = {},
  hooks: PipelineRuntimeHooks = {},
): Promise<PipelineRuntimeResult> {
  const {
    maxRetries = 1,
    autoReview = true,
    autoRepair = true,
    qualityThreshold = 75,
    repairMode = "light_repair",
    artifactSyncMode = "adaptive",
    artifactSyncPolicy,
    finalizedResultScope: _finalizedResultScope,
    ...requestInput
  } = options;
  const effectiveMaxRetries = Math.max(0, Math.min(maxRetries, 1));
  const repairAttemptsAllowed = autoRepair && repairMode !== "detect_only" ? effectiveMaxRetries : 0;
  if (options.artifactSyncPolicy === "director_v2") {
    await hooks.onCheckCancelled?.();
    const saved = await deps.loadFinalizedChapterResult?.(novelId, chapterId);
    if (saved) return resumeFinalizedPipelineChapter(deps, novelId, chapterId, saved, options, hooks);
  }
  const request = deps.validateRequest(requestInput);
  await deps.ensureNovelCharacters(novelId, "run chapter pipeline");

  const assembled = await deps.assemble(novelId, chapterId, request);
  let content = assembled.chapter.content?.trim() ? assembled.chapter.content : "";
  let retryCountUsed = 0;
  let latestResult: FinalizedRuntimeResult | null = null;
  let latestIssues: ReviewIssue[] = [];
  let pass = false;
  let latestLengthControl: ChapterRuntimePackage["lengthControl"] | undefined;
  let recoverableRepairFailure: PipelineRecoverableRepairFailure | null = null;
  let styleRewriteBaseline: StyleRewriteBaseline | undefined;
  let rewriteGuard: StyleRewriteGuard | undefined;
  let originalEvaluation: {
    content: string;
    result: FinalizedRuntimeResult;
    issues: ReviewIssue[];
    pass: boolean;
  } | null = null;
  let repairSelection: ChapterRepairSelectionRecord | null = null;

  // 归因追踪变量
  let firstFailureIssueCodes: string[] = [];
  let firstFailureClassificationCode: string | null = null;
  let firstMissingObligationKinds: string[] = [];
  let secondFailureIssueCodes: string[] = [];
  /** 熔断触发时的未解决 code 集合；为空表示未触发熔断。 */
  let repeatedUnresolvedCodes: string[] = [];

  for (let attempt = 0; attempt <= effectiveMaxRetries; attempt += 1) {
    await hooks.onCheckCancelled?.();
    if (!content.trim()) {
      const generatedDraft = await generateNonEmptyDraftFromWriter({
        deps,
        novelId,
        chapterId,
        request,
        assembled,
        hooks,
      });
      content = generatedDraft.content;
      latestLengthControl = generatedDraft.lengthControl;
      if (!generatedDraft.artifactsAlreadySynced) {
        await deps.saveDraftAndArtifacts(novelId, chapterId, content, "drafted", {
          scheduleBackgroundSync: false,
          artifactSyncMode,
          syncArtifacts: false,
        });
      }
    }

    if (!autoReview) {
      await hooks.onCheckCancelled?.();
      const finalResult: PipelineRuntimeResult = {
        reviewExecuted: false,
        pass: true,
        score: {
          coherence: 100,
          pacing: 100,
          repetition: 100,
          engagement: 100,
          voice: 100,
          overall: 100,
        },
        issues: [],
        runtimePackage: null,
        retryCountUsed,
        recoverableRepairFailure: null,
        repairSelection: null,
      };
      if (artifactSyncPolicy === "director_v2") await deps.persistFinalizedChapterResult?.(novelId, chapterId, content, finalResult);
      return resumeFinalizedPipelineChapter(deps, novelId, chapterId, {content, result: finalResult}, options, hooks);
    }

    await hooks.onStageChange?.("reviewing");
    await hooks.onCheckBudget?.(DIRECTOR_CHAPTER_PREFLIGHT_RESERVE_TOKENS, "review");
    const priorAssessment = attempt > 0 ? originalEvaluation?.result.acceptanceResult?.assessment : undefined;
    latestResult = await deps.finalizeChapterContent({
      novelId,
      chapterId,
      request,
      contextPackage: assembled.contextPackage,
      content,
      repairReviewBaseline: priorAssessment ? {
        blockingIssues: priorAssessment.blockingIssues.filter(issue => !NON_PATCHABLE_REVIEW_ISSUE_CODES.has(issue.code)),
        missingObligations: priorAssessment.missingObligations,
        repairDirectives: priorAssessment.repairDirectives,
      } : undefined,
      styleRewriteBaseline,
      lengthControl: latestLengthControl,
      runId: null,
      startMs: null,
      assertExecutionOwnership: hooks.onCheckCancelled,
    });
    await hooks.onCheckCancelled?.();
    content = latestResult.finalContent;
    if (rewriteGuard && attempt > 0) {
      const facts = latestResult.acceptanceResult?.assessment.repairVerification?.factPreservation;
      const valid = facts?.sourceContentHash === rewriteGuard.sourceContentHash
        && (facts.status === "preserved" || facts.status === "authorized_correction")
        && !latestResult.acceptanceResult?.assessment.riskTags.includes("acceptance_gate_unavailable");
      rewriteGuard = { ...rewriteGuard, checks: rewriteGuard.checks.map(check => check.code === "semantic_facts"
        ? { ...check, status: valid ? "passed" : "blocked", reason: valid ? facts!.reason : "候选未通过事实复验，保留原稿。" } : check) };
      latestResult.runtimePackage.styleReview = { ...latestResult.runtimePackage.styleReview!, rewriteGuard };
    }
    const styleLeakageIssues = detectStyleReferenceLeakageIssues(content, latestResult.runtimePackage);
    latestIssues = [
      ...toReviewIssues(latestResult.runtimePackage),
      ...toAcceptanceDirectiveIssues(latestResult.runtimePackage),
      ...styleLeakageIssues,
    ];
    const acceptanceStatus = latestResult.runtimePackage.meta?.acceptanceStatus;
    const continuePolicy = latestResult.runtimePackage.meta?.continuePolicy;
    const shouldPauseForAcceptance = continuePolicy === "pause" || acceptanceStatus === "needs_manual_review";
    const shouldRepairFromAcceptance = continuePolicy === "repair_once" || acceptanceStatus === "repairable";
    pass = !shouldPauseForAcceptance
      && !latestResult.runtimePackage.meta?.riskTags?.includes("style_review_unavailable")
      && !shouldRepairFromAcceptance
      && !latestResult.runtimePackage.audit.hasBlockingIssues
      && latestResult.runtimePackage.timelineCheck?.status !== "failed"
      && isQualityPass(latestResult.runtimePackage.audit.score, qualityThreshold)
      && styleLeakageIssues.length === 0;

    if (attempt === 0) {
      originalEvaluation = {
        content,
        result: latestResult,
        issues: latestIssues,
        pass,
      };
    } else {
      if (!originalEvaluation) {
        throw new Error("Pipeline repair selection is missing the original evaluation.");
      }
      secondFailureIssueCodes = pass ? [] : extractIssueCodes(latestResult.runtimePackage);
      repairSelection = selectChapterRepairCandidate({
        original: {
          content: originalEvaluation.content,
          pass: originalEvaluation.pass,
          runtimePackage: originalEvaluation.result.runtimePackage,
          issues: originalEvaluation.issues,
        },
        candidate: {
          content,
          pass,
          runtimePackage: latestResult.runtimePackage,
          issues: latestIssues,
          assessmentVerified: !latestResult.acceptanceResult?.assessment.riskTags?.includes("acceptance_gate_unavailable")
            && !(rewriteGuard && latestResult.acceptanceResult?.assessment.riskTags?.includes("style_review_unavailable")),
          rewriteGuard,
        },
      });
      if (repairSelection.selected === "candidate") {
        if (rewriteGuard && latestResult.runtimePackage.styleReview) {
          latestResult.runtimePackage.styleReview.autoRewritten = true;
          latestResult.runtimePackage.styleReview.originalContent = originalEvaluation.content;
        }
        await hooks.onCheckCancelled?.();
        await deps.saveDraftAndArtifacts(novelId, chapterId, content, "repaired", {
          scheduleBackgroundSync: false,
          artifactSyncMode,
          syncArtifacts: false,
        });
      } else {
        content = originalEvaluation.content;
        latestResult = originalEvaluation.result;
        latestIssues = originalEvaluation.issues;
        pass = originalEvaluation.pass;
        if (rewriteGuard && latestResult.runtimePackage.styleReview) latestResult.runtimePackage.styleReview.rewriteGuard = rewriteGuard;
      }
      break;
    }

    if (pass) {
      break;
    }

    // 收集首次失败的归因信息（只在第一次失败时记录）
    if (attempt === 0) {
      firstFailureIssueCodes = extractIssueCodes(latestResult.runtimePackage);
      firstFailureClassificationCode = latestResult.runtimePackage.failureClassification?.code ?? null;
      firstMissingObligationKinds = (latestResult.runtimePackage.obligationCoverage?.missing ?? [])
        .map((m) => String(m.kind))
        .filter((kind) => kind.trim().length > 0);
    }

    if (shouldPauseForAcceptance || !autoRepair || repairMode === "detect_only" || attempt >= effectiveMaxRetries) {
      break;
    }
    if (shouldDeferNonPatchableReviewRisk(latestResult.runtimePackage)) {
      recoverableRepairFailure = {
        chapterId,
        message: "本章部分检查未完成，正文已保留，请从章节页面重新审校。",
        repairMode,
        failureTypes: ["review_gate_unavailable"],
        occurredAt: new Date().toISOString(),
      };
      await hooks.onCheckCancelled?.();
      await deps.markChapterNeedsRepair(chapterId);
      break;
    }
    if (styleLeakageIssues.length === 0 && !shouldAttemptAutomaticRepair(latestResult.runtimePackage, repairMode)) {
      break;
    }

    // 熔断：同一批 code 已经修过一次仍未解决时不再重复消耗修复额度，直接按章节级
    // 质量债收尾（保留原稿），不升级为全局失败或重规划。
    const unresolvedCodes = normalizeIssueCodes(firstFailureIssueCodes);
    if (await hasRepeatedUnresolvedCodes(deps, novelId, chapterId, unresolvedCodes)) {
      repeatedUnresolvedCodes = unresolvedCodes;
      break;
    }
    await recordUnresolvedRepairCodes(deps, novelId, chapterId, unresolvedCodes);

    await hooks.onStageChange?.("repairing");
    await hooks.onCheckCancelled?.();
    await hooks.onCheckBudget?.(DIRECTOR_CHAPTER_PREFLIGHT_RESERVE_TOKENS, "repair");
    if (await hooks.onRetryConsumed?.("quality_repair") === false) break;
    retryCountUsed += 1;
    await hooks.onCheckCancelled?.();
    const repairResult = await repairDraftContent({
      novelTitle: assembled.novel.title,
      chapterTitle: assembled.chapter.title,
      content,
      issues: latestIssues,
      runtimePackage: latestResult.runtimePackage,
      options: {
        provider: request.provider,
        model: request.model,
        temperature: request.temperature,
        repairMode,
      },
    });
    rewriteGuard = repairResult.rewriteGuard;
    styleRewriteBaseline = repairResult.styleRewriteBaseline;
    if (repairResult.recoverableFailure) {
      if (rewriteGuard && latestResult.runtimePackage.styleReview) latestResult.runtimePackage.styleReview.rewriteGuard = rewriteGuard;
      recoverableRepairFailure = repairResult.recoverableFailure;
      await deps.markChapterNeedsRepair(chapterId);
      break;
    }
    // The issued repair still counts, but unchanged prose needs no paid re-acceptance.
    if (repairResult.content === content) break;
    const newProseFindings = detectNewSevereProseFindings(content, repairResult.content);
    if (newProseFindings.length > 0) {
      recoverableRepairFailure = {
        chapterId,
        message: `修文新增严重表达问题，保留原稿：${[...new Set(newProseFindings.map(finding => finding.message))].join("；")}`,
        repairMode,
        failureTypes: ["prose_quality_regression"],
        occurredAt: new Date().toISOString(),
      };
      await deps.markChapterNeedsRepair(chapterId);
      break;
    }
    content = repairResult.content;
  }

  if (!latestResult) {
    throw new Error("Pipeline chapter runtime did not produce a result.");
  }

  await deps.commitFinalizedChapterContent({
    novelId,
    chapterId,
    request,
    contextPackage: assembled.contextPackage,
    evaluation: latestResult,
    assertExecutionOwnership: hooks.onCheckCancelled,
  });
  // 章节通过后清除熔断记录，避免下一轮误判为"反复未解决"。
  if (pass) {
    await recordUnresolvedRepairCodes(deps, novelId, chapterId, []);
  }
  // 章节未通过时构建归因对象
  const qualityDebtAttribution: QualityDebtAttribution | null = !pass
    ? buildQualityDebtAttribution({
        repairAttemptsUsed: retryCountUsed,
        repairAttemptsAllowed,
        firstFailureIssueCodes,
        secondFailureIssueCodes,
        firstFailureClassificationCode,
        firstMissingObligationKinds,
        repeatedUnresolvedCodes,
      })
    : null;

  const reviewRetries = await currentChapterReviewRetryBudget()?.loadSummary();
  if (reviewRetries) reviewRetries.exhausted = reviewRetries.exhausted && !pass && (
    latestResult.runtimePackage.meta.riskTags?.some(tag => tag === "acceptance_gate_unavailable" || tag === "style_review_unavailable") === true
    || repairSelection?.reasonCode === "original_retained_unverified_review");
  const finalResult: PipelineRuntimeResult = {
    reviewRetries,
    reviewExecuted: !latestResult.runtimePackage.meta?.riskTags?.includes("acceptance_gate_unavailable"),
    pass,
    score: latestResult.runtimePackage.audit.score,
    issues: latestIssues,
    runtimePackage: latestResult.runtimePackage,
    retryCountUsed,
    recoverableRepairFailure,
    repairSelection,
    qualityDebtAttribution,
  };
  if (finalResult.reviewRetries) latestResult.runtimePackage.meta.reviewRetries = finalResult.reviewRetries;
  await hooks.onCheckCancelled?.();
  if (artifactSyncPolicy === "director_v2") {
    await deps.persistFinalizedChapterResult?.(novelId, chapterId, latestResult.finalContent, finalResult);
  }
  return resumeFinalizedPipelineChapter(deps, novelId, chapterId, {content: latestResult.finalContent, result: finalResult}, options, hooks);
}

/** Resumes only the saved final version: generation and acceptance never run here. */
export async function resumeFinalizedPipelineChapter(
  deps: Pick<RunPipelineChapterDeps, "syncFinalChapterArtifacts" | "markChapterGenerationState">,
  novelId: string,
  chapterId: string,
  saved: { content: string; result: PipelineRuntimeResult },
  options: PipelineRuntimeInput,
  hooks: PipelineRuntimeHooks,
): Promise<PipelineRuntimeResult> {
  await hooks.onCheckCancelled?.();
  await hooks.onCheckBudget?.(DIRECTOR_CHAPTER_PREFLIGHT_RESERVE_TOKENS, "artifact_sync");
  const artifactSyncResult = await syncFinalRetainedChapterArtifacts(
    deps,
    novelId,
    chapterId,
    saved.content,
    options.artifactSyncMode ?? "adaptive",
    saved.result.pass ? "confirmed" : "debt",
    options.artifactSyncPolicy,
  );
  assertArtifactSyncCanContinue(artifactSyncResult, options.artifactSyncPolicy);
  await hooks.onCheckCancelled?.();
  await deps.markChapterGenerationState(chapterId, saved.result.pass ? "approved" : "reviewed");
  return { ...saved.result, artifactSyncResult };
}

async function generateNonEmptyDraftFromWriter(input: {
  deps: RunPipelineChapterDeps;
  novelId: string;
  chapterId: string;
  request: ChapterRuntimeRequestInput;
  assembled: AssembledRuntimeChapter;
  hooks: PipelineRuntimeHooks;
}): Promise<{
  content: string;
  lengthControl?: ChapterRuntimePackage["lengthControl"];
  artifactsAlreadySynced?: boolean;
}> {
  let emptyAttempt = 0;
  while (true) {
    await input.hooks.onCheckCancelled?.();
    await input.hooks.onStageChange?.("generating_chapters");
    await input.hooks.onCheckBudget?.(DIRECTOR_CHAPTER_PREFLIGHT_RESERVE_TOKENS, "draft");
    try {
      const generatedDraft = await input.deps.generateDraftFromWriter({
        novelId: input.novelId,
        chapterId: input.chapterId,
        request: input.request,
        assembled: input.assembled,
      });
      const content = assertChapterContentNotEmpty(generatedDraft.content, {
        novelId: input.novelId,
        chapterId: input.chapterId,
        chapterOrder: input.assembled.chapter.order,
        source: "pipeline_chapter_writer",
        attempt: emptyAttempt + 1,
        maxEmptyRetries: EMPTY_CONTENT_GENERATION_RETRY_LIMIT,
      });
      return {
        ...generatedDraft,
        content,
      };
    } catch (error) {
      if (!isChapterEmptyContentError(error)) {
        throw error;
      }
      emptyAttempt += 1;
      const willRetry = emptyAttempt <= EMPTY_CONTENT_GENERATION_RETRY_LIMIT;
      await input.hooks.onEmptyContent?.({
        attempt: emptyAttempt,
        willRetry,
        error,
        contentLength: error.details.trimmedLength,
        rawContentLength: error.details.rawLength,
      });
      if (willRetry) {
        continue;
      }
      throw error;
    }
  }
}

async function syncFinalRetainedChapterArtifacts(
  deps: Pick<RunPipelineChapterDeps, "syncFinalChapterArtifacts">,
  novelId: string,
  chapterId: string,
  content: string,
  artifactSyncMode: PipelineRuntimeInput["artifactSyncMode"],
  contentProvenance: ContentProvenance,
  artifactSyncPolicy?: "director_v2",
): Promise<ChapterArtifactSyncResult> {
  if (!content.trim()) {
    return {
      status: "failed",
      contentHash: "",
      completedArtifacts: [],
      reason: "章节正文为空，无法提交连续性资产。",
    };
  }
  return deps.syncFinalChapterArtifacts(novelId, chapterId, content, {
    artifactSyncMode,
    contentProvenance,
    ...(artifactSyncPolicy ? { artifactSyncPolicy } : {}),
  });
}

function assertArtifactSyncCanContinue(result: ChapterArtifactSyncResult, policy?: "director_v2"): void {
  if ((result.status === "completed" || result.status === "degraded")
    && (policy !== "director_v2" || result.completedArtifacts.includes("artifact_delta"))) {
    return;
  }
  throw new ChapterArtifactSyncBoundaryError(result);
}

function isQualityPass(score: QualityScore, qualityThreshold: number): boolean {
  return score.coherence >= QUALITY_THRESHOLD.coherence
    && score.repetition >= QUALITY_THRESHOLD.repetition
    && score.engagement >= QUALITY_THRESHOLD.engagement
    && score.overall >= qualityThreshold;
}

function toReviewIssues(runtimePackage: ChapterRuntimePackage): ReviewIssue[] {
  const patchableOpenIssues = runtimePackage.audit.openIssues.filter((issue) => isPatchableReviewIssueCode(issue.code));
  const issues = patchableOpenIssues.map((issue) => ({
    severity: issue.severity,
    category: AUDIT_CATEGORY_MAP[issue.auditType],
    evidence: issue.evidence,
    fixSuggestion: issue.fixSuggestion,
  }));
  return issues.length > 0
    ? issues
    : runtimePackage.audit.reports.flatMap((report) => report.issues
      .filter((issue) => isPatchableReviewIssueCode(issue.code))
      .map((issue) => ({
        severity: issue.severity,
        category: AUDIT_CATEGORY_MAP[report.auditType],
        evidence: issue.evidence,
        fixSuggestion: issue.fixSuggestion,
      })));
}

function toAcceptanceDirectiveIssues(runtimePackage: ChapterRuntimePackage): ReviewIssue[] {
  const directives = runtimePackage.meta?.repairDirectives ?? [];
  return directives.map((directive) => ({
    severity: directive.mode === "manual" || directive.mode === "rewrite" ? "high" : "medium",
    category: directive.target === "character"
      ? "logic"
      : directive.target === "plot" || directive.target === "ending"
        ? "pacing"
        : directive.target === "voice"
          ? "voice"
          : "coherence",
    evidence: `acceptance_directive:${directive.target}`,
    fixSuggestion: directive.instruction,
  }));
}

function detectStyleReferenceLeakageIssues(
  content: string,
  runtimePackage: ChapterRuntimePackage,
): ReviewIssue[] {
  const leakedEntities = detectForbiddenStyleEntities(
    content,
    runtimePackage.context.styleContext,
  );
  if (leakedEntities.length === 0) {
    return [];
  }
  return [{
    severity: "critical",
    category: "voice",
    evidence: "Generated chapter contains source-reference entities from the bound style profile.",
    fixSuggestion: "Rewrite the chapter with transferable style guidance only; remove source-work names, places, titles, catchphrases, and iconic plot references.",
  }];
}

async function repairDraftContent(input: {
  novelTitle: string;
  chapterTitle: string;
  content: string;
  issues: ReviewIssue[];
  runtimePackage: ChapterRuntimePackage;
  options: {
    provider?: LLMProvider;
    model?: string;
    temperature?: number;
    repairMode?: "detect_only" | "light_repair" | "heavy_repair" | "continuity_only" | "character_only" | "ending_only";
  };
}): Promise<{
  content: string;
  recoverableFailure?: PipelineRecoverableRepairFailure | null;
  rewriteGuard?: StyleRewriteGuard;
  styleRewriteBaseline?: StyleRewriteBaseline;
}> {
  let repaired: Awaited<ReturnType<typeof runChapterRepairText>>;
  try {
    repaired = await runChapterRepairText({
      novelId: input.runtimePackage.novelId,
      chapterId: input.runtimePackage.chapterId,
      novelTitle: input.novelTitle,
      chapterTitle: input.chapterTitle,
      content: input.content,
      issues: input.issues,
      runtimePackage: input.runtimePackage,
      options: {
        provider: input.options.provider,
        model: input.options.model,
        temperature: input.options.temperature,
        repairMode: input.options.repairMode,
      },
    });
  } catch (error) {
    if (!(error instanceof ChapterPatchRepairFailedError)) {
      throw error;
    }
    return {
      content: input.content,
      rewriteGuard: error.rewriteGuard,
      recoverableFailure: {
        chapterId: input.runtimePackage.chapterId,
        message: error.message,
        repairMode: input.options.repairMode ?? "light_repair",
        failureTypes: error.applyResult?.failures.map((failure) => failure.failureType)
          ?? [error.plan?.requiresFullRewrite ? "full_rewrite_requested" : "patch_plan_invalid"],
        occurredAt: new Date().toISOString(),
      },
    };
  }
  return {
    content: repaired.content.trim() ? repaired.content : input.content,
    recoverableFailure: null,
    rewriteGuard: repaired.rewriteGuard,
    styleRewriteBaseline: repaired.styleRewriteBaseline,
  };
}

function shouldDeferNonPatchableReviewRisk(
  runtimePackage: ChapterRuntimePackage,
): boolean {
  const openIssues = runtimePackage.audit.openIssues ?? [];
  if (openIssues.length === 0) {
    return false;
  }
  const repairableIssues = openIssues.filter((issue) => isPatchableReviewIssueCode(issue.code));
  if (repairableIssues.length > 0) {
    return false;
  }
  // 过滤掉不可补丁化的问题后没有剩余可修复问题；若同时没有可执行的补丁指令，
  // 就不该继续消耗修复额度。
  const patchableDirectives = (runtimePackage.meta?.repairDirectives ?? [])
    .filter((directive) => directive.mode === "patch");
  return patchableDirectives.length === 0;
}

/** 从 runtimePackage 提取可修复的 openIssues code 列表（过滤空值与不可补丁化 code） */
function extractIssueCodes(runtimePackage: ChapterRuntimePackage): string[] {
  return (runtimePackage.audit.openIssues ?? [])
    .map((issue) => issue.code)
    .filter((code): code is string => isPatchableReviewIssueCode(code) && code.trim().length > 0);
}

/**
 * 熔断判定：本批未解决 code 是否与上一轮未解决记录完全一致。
 * 记录读取失败按"没有记录"处理，不阻塞章节生产。
 */
async function hasRepeatedUnresolvedCodes(
  deps: RunPipelineChapterDeps,
  novelId: string,
  chapterId: string,
  codes: string[],
): Promise<boolean> {
  if (!deps.repairCircuitBreaker || codes.length === 0) {
    return false;
  }
  try {
    return await deps.repairCircuitBreaker.hasUnresolvedRepeated(novelId, chapterId, codes);
  } catch {
    return false;
  }
}

/** 记录本轮未解决 code；传空数组表示章节已通过、清除记录。记录失败不阻塞章节生产。 */
async function recordUnresolvedRepairCodes(
  deps: RunPipelineChapterDeps,
  novelId: string,
  chapterId: string,
  codes: string[],
): Promise<void> {
  try {
    await deps.repairCircuitBreaker?.recordUnresolved(novelId, chapterId, codes);
  } catch {
    // 忽略熔断记录写入失败。
  }
}

const LENGTH_ISSUE_CODE_PREFIXES = ["LENGTH_", "length_"];

function isLengthIssueCode(code: string): boolean {
  return LENGTH_ISSUE_CODE_PREFIXES.some((prefix) => code.startsWith(prefix));
}

/** 根据收集到的埋点数据构建结构化归因 */
function buildQualityDebtAttribution(input: {
  repairAttemptsUsed: number;
  repairAttemptsAllowed: number;
  firstFailureIssueCodes: string[];
  secondFailureIssueCodes: string[];
  firstFailureClassificationCode: string | null;
  firstMissingObligationKinds: string[];
  repeatedUnresolvedCodes: string[];
}): QualityDebtAttribution {
  const {
    repairAttemptsUsed,
    repairAttemptsAllowed,
    firstFailureIssueCodes,
    secondFailureIssueCodes,
    firstFailureClassificationCode,
    firstMissingObligationKinds,
    repeatedUnresolvedCodes,
  } = input;

  // 根因 A：首次和二次 codes 完全一致（修复未解决义务问题）
  const hasBothFailures = secondFailureIssueCodes.length > 0;
  const firstSet = new Set(firstFailureIssueCodes);
  const secondSet = new Set(secondFailureIssueCodes);
  const sameObligationRepeated = hasBothFailures
    && firstSet.size > 0
    && firstSet.size === secondSet.size
    && [...firstSet].every((code) => secondSet.has(code));

  // 根因 D：义务分类 = 义务不可达
  const planMisaligned = firstFailureClassificationCode === "draft_obligation_unmet"
    || firstFailureClassificationCode === "replan_required";

  // 根因 E：首次 length 类、二次 content 类（签名漂移）
  const firstHasLengthOnly = firstFailureIssueCodes.length > 0
    && firstFailureIssueCodes.every(isLengthIssueCode);
  const secondHasContentIssue = secondFailureIssueCodes.some((code) => !isLengthIssueCode(code));
  const lengthVsContentDrift = hasBothFailures && firstHasLengthOnly && secondHasContentIssue;

  return {
    repairAttemptsUsed,
    repairAttemptsAllowed,
    firstFailureIssueCodes,
    secondFailureIssueCodes,
    firstFailureClassificationCode,
    patchAnchorFailed: false,
    sameObligationRepeated,
    planMisaligned,
    lengthVsContentDrift,
    missingObligationKinds: firstMissingObligationKinds,
    repeatedUnresolvedCodes,
  };
}

