import {
  storyTimeIntervalSchema,
  type StoryTimeIntervalReceipt,
  type StoryTimePoint,
} from "@ai-novel/shared/types/timeline";

export type StoryIntervalErrorCode =
  | "STORY_INTERVAL_INVALID"
  | "STORY_INTERVAL_CLOCK_MISMATCH"
  | "STORY_INTERVAL_PRECISION_MISMATCH";

export interface StoryIntervalFailure {
  ok: false;
  code: StoryIntervalErrorCode;
  message: string;
}

export type StoryIntervalResult = { ok: true; receipt: StoryTimeIntervalReceipt } | StoryIntervalFailure;

const MINUTES_PER_DAY = 1440;
const MINUTES_PER_WEEK = 10080;

function isMonthPoint(point: StoryTimePoint): point is { clock: string; dayOfMonth: number; minuteOfDay?: number } {
  return "dayOfMonth" in point;
}

function dayIndex(point: StoryTimePoint): number {
  return isMonthPoint(point)
    ? point.dayOfMonth - 1
    : (point.week - 1) * 7 + point.weekday - 1;
}

function coordinate(point: StoryTimePoint): number {
  return dayIndex(point) * MINUTES_PER_DAY + (point.minuteOfDay ?? 0);
}

/**
 * 只在已陈述的时间点上做本地算术，不据此建立虚构事实。
 * 两种刻度互斥：周刻度 {clock,week,weekday}，月刻度 {clock,dayOfMonth}。
 */
export function computeStoryInterval(input: unknown): StoryIntervalResult {
  const parsed = storyTimeIntervalSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "STORY_INTERVAL_INVALID",
      message: "需要两个合法的故事时间点：周刻度填 week 与 weekday（周一为 1），月刻度填 dayOfMonth，且 clock 不能为空。",
    };
  }
  const { start, end } = parsed.data;
  if (!start.clock || start.clock !== end.clock) {
    return {
      ok: false,
      code: "STORY_INTERVAL_CLOCK_MISMATCH",
      message: "两个时间点必须共用同一个时间原点（clock 完全一致），先按原文确认它们属于同一段时间。",
    };
  }
  if (isMonthPoint(start) !== isMonthPoint(end)) {
    return {
      ok: false,
      code: "STORY_INTERVAL_CLOCK_MISMATCH",
      message: "两个时间点必须使用同一时间刻度：要么都按周，要么都按月。",
    };
  }
  if ((start.minuteOfDay === undefined) !== (end.minuteOfDay === undefined)) {
    return {
      ok: false,
      code: "STORY_INTERVAL_PRECISION_MISMATCH",
      message: "两个时间点的时间精度必须一致：都知道具体时刻就都填 minuteOfDay，不知道就都不填，未知时间不等于午夜。",
    };
  }

  const minutes = coordinate(end) - coordinate(start);
  const absolute = Math.abs(minutes);
  const receipt: StoryTimeIntervalReceipt = {
    kind: "story_interval",
    scale: isMonthPoint(start) ? "month" : "week",
    clock: start.clock,
    precision: start.minuteOfDay === undefined ? "days" : "minutes",
    direction: Math.sign(minutes) as -1 | 0 | 1,
    elapsedMinutes: minutes,
    elapsedDays: minutes / MINUTES_PER_DAY,
    elapsedCalendarDays: dayIndex(end) - dayIndex(start),
    magnitude: {
      weeks: Math.floor(absolute / MINUTES_PER_WEEK),
      days: Math.floor((absolute % MINUTES_PER_WEEK) / MINUTES_PER_DAY),
      hours: Math.floor((absolute % MINUTES_PER_DAY) / 60),
      minutes: absolute % 60,
    },
    exactWholeWeeks: minutes % MINUTES_PER_WEEK === 0,
  };
  return { ok: true, receipt };
}

export type ChapterStoryTimeIssueCode =
  | StoryIntervalErrorCode
  | "STORY_TIME_INDEX_MISMATCH"
  | "STORY_TIME_REGRESSION";

export interface ChapterStoryTimeIssue {
  code: ChapterStoryTimeIssueCode;
  severity: "warning" | "error";
  message: string;
  evidence?: string;
  suggestedFix?: string;
}

export interface ChapterStoryTimeClaim {
  storyDayIndex?: number | null;
  label?: string | null;
  interval?: unknown;
}

export interface ResolvedChapterStoryTime {
  storyDayIndex: number | null;
  label: string | null;
  receipt: StoryTimeIntervalReceipt | null;
  /** 声明值与确定性计算不一致、已改用计算结果时为 true。 */
  corrected: boolean;
  issue: ChapterStoryTimeIssue | null;
}

function readDayIndex(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function magnitudeText(receipt: StoryTimeIntervalReceipt): string {
  const { weeks, days, hours, minutes } = receipt.magnitude;
  return [
    weeks > 0 ? `${weeks} 周` : "",
    days > 0 ? `${days} 天` : "",
    hours > 0 ? `${hours} 小时` : "",
    minutes > 0 ? `${minutes} 分钟` : "",
  ].filter(Boolean).join(" ") || "同一时刻";
}

/**
 * 用确定性算术复核本章时间声明。
 * 上一章锚点视为区间起点所在的故事日；只有同时具备上一章故事日与结构化区间时才推导本章故事日。
 */
export function resolveChapterStoryTime(input: {
  previous?: { storyDayIndex?: number | null; label?: string | null } | null;
  claimed?: ChapterStoryTimeClaim | null;
}): ResolvedChapterStoryTime {
  const claimedIndex = readDayIndex(input.claimed?.storyDayIndex);
  const previousIndex = readDayIndex(input.previous?.storyDayIndex);
  const label = input.claimed?.label?.trim() || null;
  const interval = input.claimed?.interval;

  if (interval === null) {
    return {
      storyDayIndex: claimedIndex ?? previousIndex,
      label,
      receipt: null,
      corrected: false,
      issue: {
        code: "STORY_INTERVAL_INVALID",
        severity: "warning",
        message: "本章填写的故事时间点无法解析，间隔未复核。",
        suggestedFix: "用同一时间原点、同一刻度和一致精度重新填写上一章与本章的时间点；或留空，仅保留时间描述。",
      },
    };
  }

  if (interval === undefined) {
    return {
      storyDayIndex: claimedIndex ?? previousIndex,
      label,
      receipt: null,
      corrected: false,
      issue: null,
    };
  }

  const computed = computeStoryInterval(interval);
  if (!computed.ok) {
    return {
      storyDayIndex: claimedIndex ?? previousIndex,
      label,
      receipt: null,
      corrected: false,
      issue: {
        code: computed.code,
        severity: "warning",
        message: `本章故事时间间隔无法复核：${computed.message}`,
        suggestedFix: "在时间锚点的 interval 里用同一时间原点、同一刻度和一致精度给出上一章与本章的时间点，系统才能复算间隔天数。",
      },
    };
  }

  const receipt = computed.receipt;
  const derived = previousIndex == null ? null : previousIndex + receipt.elapsedCalendarDays;
  const storyDayIndex = derived ?? claimedIndex;
  const corrected = derived != null && claimedIndex != null && claimedIndex !== derived;
  const magnitude = magnitudeText(receipt);

  if (corrected) {
    return {
      storyDayIndex,
      label,
      receipt,
      corrected: true,
      issue: {
        code: "STORY_TIME_INDEX_MISMATCH",
        severity: "warning",
        message: `本章声明的故事时间与原文时间点不一致，已按确定性计算更正为第 ${storyDayIndex} 天。`,
        evidence: `上一章第 ${previousIndex} 天，原文间隔 ${magnitude}，按声明应为第 ${derived} 天；本章声明第 ${claimedIndex} 天。`,
        suggestedFix: "复核正文里的相对时间表述，确认上一章与本章时间点是否取自同一参照。",
      },
    };
  }
  if (receipt.direction < 0) {
    return {
      storyDayIndex,
      label,
      receipt,
      corrected: false,
      issue: {
        code: "STORY_TIME_REGRESSION",
        severity: "warning",
        message: `本章故事时间比上一章提前了 ${magnitude}，需要确认是否为回忆或插叙。`,
        evidence: `按时间点计算：第 ${previousIndex ?? "未知"} 天之后回到第 ${storyDayIndex ?? "未知"} 天。`,
        suggestedFix: "若不是回忆或插叙，请调整本章时间点或上一章的时间表述。",
      },
    };
  }
  return { storyDayIndex, label, receipt, corrected: false, issue: null };
}
