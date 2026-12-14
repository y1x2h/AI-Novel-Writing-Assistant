import UiText from "@/components/i18n/LocalizedText";
import { i18n as uiI18n, useTranslation as useUiTranslation, toUiText as uiTextValue } from "@/i18n";
import { isStyleIssueRewritable, type StyleDetectionReport, type StyleRewriteGuard, type StyleRewriteRecheck, type StyleRewriteScope } from "@ai-novel/shared/types/styleEngine";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export { StyleProtectedFragmentEditor } from "./StyleProtectedFragmentEditor";
export { StyleRewriteLedgerList } from "./StyleRewriteLedgerList";

const layerLabels = { surface: "句子表达", discourse: "段落衔接", narrative: "叙事建议" };

function issueActionLabel(issue: StyleDetectionReport["violations"][number]): string {
  if (issue.disposition === "keep") return "建议保留";
  if (issue.disposition === "human_review") return "需要你判断";
  return isStyleIssueRewritable(issue) ? "可局部修订" : "仅提供建议";
}

const rewriteScopeOptions: Array<{ value: StyleRewriteScope; label: string; hint: string }> = [
  { value: "in_place", label: "轻改", hint: "只换词和短语，不删整句" },
  { value: "sentence", label: "中改", hint: "可以重写整句，删除不超过 15%" },
  { value: "free", label: "重写", hint: "可以重写段落，删除不超过 35%" },
];

/** 修订力度是给零基础作者的三档旋钮：轻改 / 中改 / 重写。 */
export function StyleRewriteScopeSelect({ value, onChange, disabled }: {
  value: StyleRewriteScope;
  onChange: (value: StyleRewriteScope) => void;
  disabled?: boolean;
}) {
  const current = rewriteScopeOptions.find((option) => option.value === value) ?? rewriteScopeOptions[2];
  return <div className="flex flex-wrap items-center gap-2">
    <span className="text-xs text-muted-foreground">修订力度</span>
    <Select value={value} onValueChange={(next) => onChange(next as StyleRewriteScope)} disabled={disabled}>
      <SelectTrigger className="h-9 w-[168px] text-xs" aria-label="修订力度">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {rewriteScopeOptions.map((option) => <SelectItem key={option.value} value={option.value} className="text-xs">
          {option.label} · {option.hint}
        </SelectItem>)}
      </SelectContent>
    </Select>
    <span className="text-xs text-muted-foreground">{current.hint}</span>
  </div>;
}

export function StyleRiskReport({ report }: { report: StyleDetectionReport }) {
  useUiTranslation("styleReview");
  return <section aria-label={uiI18n.t("styleCheckResults", {ns: "styleReview"})} className="space-y-4 text-sm">
    <div className="space-y-1">
      <div className="font-medium text-foreground"><UiText namespace="styleReview" messageKey="expressionRiskScore" values={{riskScore: (report.riskScore)}} /></div>
      <p className="leading-6 text-muted-foreground">{report.summary}</p>
    </div>
    {report.violations.length ? <div className="divide-y divide-border/40">
      {report.violations.map((issue, index) => <article key={`${issue.ruleId}-${index}`} className="space-y-2 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="font-medium text-foreground">{issue.ruleName}</h4>
          <span className="text-xs text-muted-foreground">{issue.layer ? layerLabels[issue.layer] : uiI18n.t("styleReminder", {ns: "styleReview"})} · {issueActionLabel(issue)}</span>
        </div>
        <p className="leading-6 text-muted-foreground">{issue.reason}</p>
        <blockquote className="whitespace-pre-wrap rounded-md bg-muted/30 px-3 py-2 leading-6 text-foreground">{issue.excerpt}</blockquote>
        <p className="leading-6 text-muted-foreground"><UiText namespace="styleReview" messageKey="suggestionLabel" values={{suggestion: (issue.suggestion)}} /></p>
        {issue.layer === "narrative" ? <p className="text-xs leading-5 text-muted-foreground">{uiI18n.t("aiDraftRevisionPlan", {ns: "styleReview"})}</p> : null}
      </article>)}
    </div> : <p className="text-muted-foreground">{uiI18n.t("noExpressionIssues", {ns: "styleReview"})}</p>}
  </section>;
}

export function StyleRewriteProtection({ guard, retainedOriginal, recheck }: {
  guard?: StyleRewriteGuard;
  retainedOriginal?: boolean;
  recheck?: StyleRewriteRecheck;
}) {
  useUiTranslation("styleReview");
  const blocked = guard?.checks.filter(check => check.status === "blocked") ?? [];
  const advisory = guard?.checks.filter(check => check.status === "advisory") ?? [];
  return <div role="status" className={`space-y-1 rounded-md px-3 py-2 text-sm leading-6 ${blocked.length ? "bg-amber-500/10 text-foreground" : "bg-muted/30 text-muted-foreground"}`}>
    <p className="font-medium">{retainedOriginal ? uiI18n.t("keepOriginal", {ns: "styleReview"}) : uiI18n.t("localRevisionPreview", {ns: "styleReview"})}</p>
    {blocked.map(check => <p key={check.code}>{check.reason}</p>)}
    {advisory.map(check => <p key={check.code} className="text-amber-700">{check.reason}</p>)}
    {!blocked.length ? <p>{retainedOriginal ? uiI18n.t("noSafeReplacements", {ns: "styleReview"}) : uiI18n.t("compareToneActionsInfo", {ns: "styleReview"})}</p> : null}
    {recheck ? <p>本次修订处理 {recheck.resolved} 处，仍有 {recheck.remaining} 处保留；表达风险参考分 {recheck.beforeRiskScore} → {recheck.afterRiskScore}。</p> : null}
    {recheck?.introduced.length ? <div className="text-xs leading-5">
      <p>复测新增 {recheck.introduced.length} 处需要留意：</p>
      <ul className="list-disc space-y-1 pl-4">
        {recheck.introduced.slice(0, 3).map((issue, index) => <li key={`${issue.ruleId}-${index}`}>
          {issue.ruleName}：{issue.excerpt}
        </li>)}
      </ul>
    </div> : null}
    {guard?.checks.some(check => check.code === "semantic_facts" && check.status === "not_checked") && !retainedOriginal
      ? <p className="text-xs">{uiI18n.t("verifyPreviewWithSettings", {ns: "styleReview"})}</p> : null}
  </div>;
}
