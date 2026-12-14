import type { LLMProvider } from "@ai-novel/shared/types/llm";
import type { StyleDetectionReport } from "@ai-novel/shared/types/styleEngine";
import { isStyleIssueRewritable } from "@ai-novel/shared/types/styleEngine";
import { StyleSignalPolicyResolver, scanStyleSignals } from "./signals";
import { runStructuredPrompt } from "../../prompting/core/promptRunner";
import { styleDetectionPrompt } from "../../prompting/prompts/style/style.prompts";
import {
  buildFullStyleContractText,
  buildStyleContractMetaText,
  inferStyleIssueCategory,
  inferStyleViolationSource,
} from "./styleContractText";
import { StyleRuntimeResolver } from "./StyleRuntimeResolver";
import {
  buildAntiAiRuleCatalogText,
  buildAntiAiRuleDirectiveText,
  listPreviewAntiAiRules,
  mergeAntiAiRules,
} from "./antiAiPreviewRules";

interface DetectionInput {
  content: string;
  styleProfileId?: string;
  novelId?: string;
  chapterId?: string;
  taskStyleProfileId?: string;
  previewAntiAiRuleIds?: string[];
  provider?: LLMProvider;
  model?: string;
  temperature?: number;
}

export class StyleDetectionService {
  private readonly resolver = new StyleRuntimeResolver();
  private readonly signalPolicyResolver = new StyleSignalPolicyResolver();

  async check(input: DetectionInput): Promise<StyleDetectionReport> {
    const resolved = await this.resolver.resolve({
      styleProfileId: input.styleProfileId,
      novelId: input.novelId,
      chapterId: input.chapterId,
      taskStyleProfileId: input.taskStyleProfileId,
    });
    const previewRules = await listPreviewAntiAiRules(input.previewAntiAiRuleIds);
    const existingRuleIds = new Set(resolved.antiAiRules.map((rule) => rule.id));
    const extraPreviewRules = previewRules.filter((rule) => !existingRuleIds.has(rule.id));
    const antiRules = mergeAntiAiRules(resolved.antiAiRules, previewRules);
    const appliedRuleIds = antiRules.map((rule) => rule.id);
    const contract = resolved.context.compiledBlocks?.contract ?? null;
    const styleContractText = [
      buildFullStyleContractText(contract),
      buildAntiAiRuleDirectiveText(extraPreviewRules),
    ].filter(Boolean).join("\n\n");
    const styleContractMetaText = buildStyleContractMetaText(contract);
    const antiRuleCatalogText = buildAntiAiRuleCatalogText(antiRules);

    if (!styleContractText && antiRules.length === 0) {
      return {
        riskScore: 0,
        summary: "当前没有可执行的写法检测约束，未执行写法违规检测。",
        violations: [],
        canAutoRewrite: false,
        appliedRuleIds,
      };
    }

    // 检测阈值跟随当前生效写法：不同语体不共用同一套敏感度，未声明校准即回退全局默认。
    const signalScan = scanStyleSignals(
      input.content,
      this.signalPolicyResolver.resolve(resolved.primaryProfile?.languageRules ?? null),
    );
    const result = await runStructuredPrompt({
      asset: styleDetectionPrompt,
      promptInput: {
        styleContractText: styleContractText || "none",
        styleContractMetaText: styleContractMetaText || "none",
        antiRuleCatalogText: antiRuleCatalogText || "none",
        content: input.content,
        allowedRuleIds: appliedRuleIds,
        styleSignals: signalScan,
      },
      options: {
        novelId: input.novelId,
        chapterId: input.chapterId,
        provider: input.provider,
        model: input.model,
        temperature: input.temperature ?? 0.2,
      },
    });
    const parsed = result.output;
    const violations = (parsed.violations ?? []).map((item) => {
      const matchedRule = antiRules.find((rule) => rule.id === item.ruleId || rule.name === item.ruleName);
      const ruleId = matchedRule?.id ?? item.ruleId ?? item.ruleName;
      const ruleType = matchedRule?.type ?? item.ruleType;
      const source = inferStyleViolationSource(ruleId, contract);
      // keep / human_review 只是报告，不授予自动改写权限；旧报告缺失时按 fix 处理。
      const disposition = item.disposition ?? "fix";
      return {
        ruleId, ruleName: matchedRule?.name ?? item.ruleName, ruleType,
        severity: matchedRule?.severity ?? item.severity, source, layer: item.layer,
        issueCategory: inferStyleIssueCategory({ issueCategory: item.issueCategory, source, ruleType }),
        excerpt: item.excerpt, reason: item.reason, suggestion: item.suggestion,
        disposition,
        canAutoRewrite: disposition === "fix" && isStyleIssueRewritable(item, matchedRule?.autoRewrite ?? true),
      };
    });
    return {
      riskScore: Math.max(0, Math.min(100, Math.round(parsed.riskScore ?? 0))),
      summary: parsed.summary ?? "",
      violations,
      canAutoRewrite: violations.some(item => item.canAutoRewrite),
      appliedRuleIds,
      signalScan,
    };
  }
}
