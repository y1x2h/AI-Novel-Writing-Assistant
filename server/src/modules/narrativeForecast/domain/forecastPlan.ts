import { createHash } from "node:crypto";
import {
  NARRATIVE_FORECAST_BRANCH_COUNT_MAX,
  NARRATIVE_FORECAST_BRANCH_COUNT_MIN,
  NARRATIVE_FORECAST_HORIZON_MAX,
  NARRATIVE_FORECAST_HORIZON_MIN,
  type NarrativeForecastBeat,
  type NarrativeForecastBranch,
  type NarrativeForecastBranchDraft,
} from "@ai-novel/shared/types/narrativeForecast";

export interface ForecastWindow {
  baseChapter: number;
  horizon: number;
}

/** 服务端只做边界校验与编号分配，分支内容全部来自 AI 判断。 */
export function assertForecastRequestShape(input: {
  branchCount: number;
  horizon: number;
  baseChapter: number;
}): void {
  if (!Number.isInteger(input.baseChapter) || input.baseChapter < 0) {
    throw new RangeError("推演基准章节必须是不小于 0 的整数。");
  }
  if (
    !Number.isInteger(input.branchCount)
    || input.branchCount < NARRATIVE_FORECAST_BRANCH_COUNT_MIN
    || input.branchCount > NARRATIVE_FORECAST_BRANCH_COUNT_MAX
  ) {
    throw new RangeError(
      `分支数量必须是 ${NARRATIVE_FORECAST_BRANCH_COUNT_MIN} 到 ${NARRATIVE_FORECAST_BRANCH_COUNT_MAX} 之间的整数。`,
    );
  }
  if (
    !Number.isInteger(input.horizon)
    || input.horizon < NARRATIVE_FORECAST_HORIZON_MIN
    || input.horizon > NARRATIVE_FORECAST_HORIZON_MAX
  ) {
    throw new RangeError(
      `推演跨度必须是 ${NARRATIVE_FORECAST_HORIZON_MIN} 到 ${NARRATIVE_FORECAST_HORIZON_MAX} 之间的整数。`,
    );
  }
}

export function forecastChapterRange(window: ForecastWindow): { start: number; end: number } {
  return { start: window.baseChapter + 1, end: window.baseChapter + window.horizon };
}

/** 节拍只能落在本次推演窗口内：越界夹回边界，同章只保留首个节拍，并按章节号排序。 */
export function normalizeForecastBeats(
  beats: NarrativeForecastBeat[],
  window: ForecastWindow,
): NarrativeForecastBeat[] {
  const { start, end } = forecastChapterRange(window);
  const seen = new Set<number>();
  const normalized: NarrativeForecastBeat[] = [];
  for (const beat of beats) {
    const chapter = Math.min(Math.max(beat.chapter, start), end);
    if (seen.has(chapter)) {
      continue;
    }
    seen.add(chapter);
    normalized.push({ ...beat, chapter });
  }
  return normalized.sort((left, right) => left.chapter - right.chapter);
}

/** branchId 由服务端按模型返回顺序分配，保证同一份输出每次落库的编号一致。 */
export function assignForecastBranchIds(
  drafts: NarrativeForecastBranchDraft[],
  window: ForecastWindow,
): NarrativeForecastBranch[] {
  return drafts.map((draft, index) => ({
    ...draft,
    branchId: `branch-${index + 1}`,
    beats: normalizeForecastBeats(draft.beats, window),
  }));
}

/** 上下文指纹用于判断一份推演是否还成立，不参与创作判断。 */
export function computeForecastContextFingerprint(input: {
  novelId: string;
  divergence: string;
  branchCount: number;
  horizon: number;
  baseChapter: number;
  contextText: string;
}): string {
  const payload = [
    input.novelId,
    input.divergence.trim(),
    String(input.branchCount),
    String(input.horizon),
    String(input.baseChapter),
    input.contextText,
  ].join("\u0000");
  return createHash("sha256").update(payload).digest("hex").slice(0, 32);
}
