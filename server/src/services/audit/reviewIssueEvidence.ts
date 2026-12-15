import type { ReviewIssue, ReviewIssueDisposition } from "@ai-novel/shared/types/novel";

const DISPOSITION_PRIORITY: Record<ReviewIssueDisposition, number> = {
  blocking: 0,
  advisory: 1,
  observation: 2,
};

/**
 * 处置分类缺失时按严重度回退，供排序与展示使用。
 * 校验只针对 AI 显式声明为 blocking 的问题，避免把历史输出变成新的失败来源。
 */
export function resolveReviewIssueDisposition(issue: Pick<ReviewIssue, "severity" | "disposition">): ReviewIssueDisposition {
  if (issue.disposition) {
    return issue.disposition;
  }
  if (issue.severity === "critical" || issue.severity === "high") {
    return "blocking";
  }
  return issue.severity === "medium" ? "advisory" : "observation";
}

/** 去掉空白与常见标点后比较，避免模型摘录时只差一个逗号就被判为伪造引用。 */
export function normalizeReviewEvidenceText(value: string): string {
  return value.replace(/[\s\u3000]/gu, "").replace(/[，。、；：！？""''（）()《》〈〉…—－\-·.,;:!?"'`]/gu, "");
}

/**
 * 双证据约束：blocking 问题必须给出可定位的原文摘录与规则依据。
 * 摘录只要给了就必须能在正文中找到，防止模型凭空造句。
 */
export function assertReviewIssueEvidence(issues: ReviewIssue[], content: string): void {
  const normalizedContent = normalizeReviewEvidenceText(content);
  for (const issue of issues) {
    const quote = issue.quote?.trim();
    if (quote) {
      if (quote.length < 4) {
        throw new Error(`审稿问题「${issue.category}」的原文摘录过短，请摘录至少 4 个字的正文原文。`);
      }
      if (quote.length > 200) {
        throw new Error(`审稿问题「${issue.category}」的原文摘录过长，请压缩到 200 字以内的正文片段。`);
      }
      if (!normalizedContent.includes(normalizeReviewEvidenceText(quote))) {
        throw new Error(`审稿问题「${issue.category}」的原文摘录在正文中找不到，请逐字摘录正文里真实存在的文字。`);
      }
    }
    if (issue.disposition !== "blocking") {
      continue;
    }
    if (!quote) {
      throw new Error(`审稿问题「${issue.category}」被标为必须修，必须同时给出正文原文摘录 quote。`);
    }
    if (!issue.ruleBasis) {
      throw new Error(`审稿问题「${issue.category}」被标为必须修，必须同时给出规则依据 ruleBasis。`);
    }
    if (issue.ruleBasis === "author_taste") {
      throw new Error(`审稿问题「${issue.category}」被标为必须修，但规则依据是作者口味；请降级为建议改或只作提示。`);
    }
  }
}

/** 修复时先处理必须改，再处理建议改，提示类问题排最后。 */
export function orderReviewIssuesByDisposition<T extends Pick<ReviewIssue, "severity" | "disposition">>(issues: T[]): T[] {
  return issues.slice().sort((left, right) =>
    DISPOSITION_PRIORITY[resolveReviewIssueDisposition(left)] - DISPOSITION_PRIORITY[resolveReviewIssueDisposition(right)]);
}
