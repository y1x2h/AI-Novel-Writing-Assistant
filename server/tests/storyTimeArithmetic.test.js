const test = require("node:test");
const assert = require("node:assert/strict");

const {
  computeStoryInterval,
  resolveChapterStoryTime,
} = require("../dist/modules/timeline/domain/storyTimeArithmetic.js");
const { TimelineCheckerService } = require("../dist/modules/timeline/timeline-checker.service.js");
const { timelineExtractorOutputSchema } = require("../dist/prompting/prompts/novel/timelineExtractor.prompts.js");

function weekPoint(weekday, extra = {}) {
  return { clock: "自第一章清晨起", week: 1, weekday, ...extra };
}

test("week scale interval computes exact calendar days", () => {
  const result = computeStoryInterval({ start: weekPoint(1), end: weekPoint(3) });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.scale, "week");
  assert.equal(result.receipt.precision, "days");
  assert.equal(result.receipt.direction, 1);
  assert.equal(result.receipt.elapsedCalendarDays, 2);
  assert.equal(result.receipt.elapsedDays, 2);
  assert.equal(result.receipt.elapsedMinutes, 2880);
  assert.deepEqual(result.receipt.magnitude, { weeks: 0, days: 2, hours: 0, minutes: 0 });
  assert.equal(result.receipt.exactWholeWeeks, false);
});

test("minute precision interval keeps hours and minutes without inventing midnight", () => {
  const result = computeStoryInterval({
    start: weekPoint(1, { minuteOfDay: 20 * 60 }),
    end: weekPoint(2, { minuteOfDay: 8 * 60 }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.precision, "minutes");
  assert.equal(result.receipt.elapsedMinutes, 720);
  assert.equal(result.receipt.elapsedCalendarDays, 1);
  assert.deepEqual(result.receipt.magnitude, { weeks: 0, days: 0, hours: 12, minutes: 0 });
});

test("month scale interval counts whole weeks exactly", () => {
  const result = computeStoryInterval({
    start: { clock: "故事四月", dayOfMonth: 1 },
    end: { clock: "故事四月", dayOfMonth: 15 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.scale, "month");
  assert.equal(result.receipt.elapsedCalendarDays, 14);
  assert.equal(result.receipt.exactWholeWeeks, true);
});

test("interval rejects mismatched clock, scale and precision", () => {
  const clockMismatch = computeStoryInterval({
    start: { clock: "故事四月", dayOfMonth: 1 },
    end: { clock: "故事五月", dayOfMonth: 2 },
  });
  assert.equal(clockMismatch.ok, false);
  assert.equal(clockMismatch.code, "STORY_INTERVAL_CLOCK_MISMATCH");

  const scaleMismatch = computeStoryInterval({
    start: weekPoint(1),
    end: { clock: "自第一章清晨起", dayOfMonth: 3 },
  });
  assert.equal(scaleMismatch.ok, false);
  assert.equal(scaleMismatch.code, "STORY_INTERVAL_CLOCK_MISMATCH");

  const precisionMismatch = computeStoryInterval({
    start: weekPoint(1),
    end: weekPoint(2, { minuteOfDay: 480 }),
  });
  assert.equal(precisionMismatch.ok, false);
  assert.equal(precisionMismatch.code, "STORY_INTERVAL_PRECISION_MISMATCH");

  const invalid = computeStoryInterval({
    start: { clock: "故事四月", dayOfMonth: 1 },
    end: { clock: "故事四月", dayOfMonth: 32 },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, "STORY_INTERVAL_INVALID");
});

test("resolved story day follows deterministic arithmetic instead of the declared number", () => {
  const consistent = resolveChapterStoryTime({
    previous: { storyDayIndex: 3 },
    claimed: { storyDayIndex: 5, label: "两天后", interval: { start: weekPoint(1), end: weekPoint(3) } },
  });
  assert.equal(consistent.storyDayIndex, 5);
  assert.equal(consistent.corrected, false);
  assert.equal(consistent.issue, null);
  assert.equal(consistent.receipt.elapsedCalendarDays, 2);

  const corrected = resolveChapterStoryTime({
    previous: { storyDayIndex: 3 },
    claimed: { storyDayIndex: 9, label: "两天后", interval: { start: weekPoint(1), end: weekPoint(3) } },
  });
  assert.equal(corrected.storyDayIndex, 5);
  assert.equal(corrected.corrected, true);
  assert.equal(corrected.issue.code, "STORY_TIME_INDEX_MISMATCH");
  assert.match(corrected.issue.evidence, /第 5 天/);
});

test("resolved story day keeps the model claim when no verifiable interval or base day exists", () => {
  const noInterval = resolveChapterStoryTime({
    previous: { storyDayIndex: 3 },
    claimed: { storyDayIndex: 6, label: "三日后" },
  });
  assert.equal(noInterval.storyDayIndex, 6);
  assert.equal(noInterval.receipt, null);
  assert.equal(noInterval.issue, null);

  const noBaseDay = resolveChapterStoryTime({
    previous: { storyDayIndex: null },
    claimed: { storyDayIndex: 2, interval: { start: weekPoint(1), end: weekPoint(3) } },
  });
  assert.equal(noBaseDay.storyDayIndex, 2);
  assert.equal(noBaseDay.receipt.elapsedCalendarDays, 2);
  assert.equal(noBaseDay.issue, null);
});

test("backwards interval is reported as a possible flashback instead of silently accepted", () => {
  const result = resolveChapterStoryTime({
    previous: { storyDayIndex: 10 },
    claimed: {
      storyDayIndex: 7,
      interval: {
        start: { clock: "自第一章清晨起", week: 2, weekday: 3 },
        end: { clock: "自第一章清晨起", week: 1, weekday: 7 },
      },
    },
  });
  assert.equal(result.storyDayIndex, 7);
  assert.equal(result.issue.code, "STORY_TIME_REGRESSION");
  assert.equal(result.issue.severity, "warning");
});

test("unverifiable interval surfaces an arithmetic issue without failing the check", () => {
  const checker = new TimelineCheckerService();
  const storyTime = resolveChapterStoryTime({
    previous: { storyDayIndex: 3 },
    claimed: { storyDayIndex: 9, interval: { start: weekPoint(1), end: weekPoint(3) } },
  });
  const result = checker.checkChapter({
    novelId: "novel-1",
    chapterId: "chapter-9",
    chapterIndex: 9,
    extractedEvents: [],
    timelineContext: {
      currentChapterIndex: 9,
      currentTime: { storyDayIndex: 3, label: "第三日" },
      previousEvents: [],
      plannedEventsThisChapter: [],
      openHooks: [],
      blockingHooks: [],
      softHooks: [],
      addressedHooks: [],
      forbiddenEvents: [],
      continuityRequirements: [],
      knownStateChanges: [],
    },
    chapterContent: "三日过去。",
    storyTime,
  });
  const issues = result.issues.filter((issue) => issue.type === "time_arithmetic_mismatch");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "warning");
  assert.match(issues[0].message, /第 5 天/);
  assert.equal(result.status, "warning");
});

test("extractor schema keeps valid intervals and marks unparseable ones", () => {
  const valid = timelineExtractorOutputSchema.parse({
    timeAnchor: {
      storyDayIndex: "2",
      label: "两天后",
      interval: { start: { clock: "自第一章清晨起", week: "1", weekday: "1" }, end: { clock: "自第一章清晨起", week: "1", weekday: "3" } },
    },
  });
  assert.equal(valid.timeAnchor.storyDayIndex, 2);
  assert.equal(valid.timeAnchor.interval.end.weekday, 3);

  const malformed = timelineExtractorOutputSchema.parse({
    timeAnchor: { label: "时间不明", interval: { start: { clock: "" }, end: { clock: "" } } },
  });
  assert.equal(malformed.timeAnchor.interval, null);
  assert.equal(malformed.timeAnchor.label, "时间不明");

  const undeclared = timelineExtractorOutputSchema.parse({ timeAnchor: { label: "时间不明" } });
  assert.equal(undeclared.timeAnchor.interval, undefined);
});

test("declared but unparseable interval is reported instead of silently ignored", () => {
  const result = resolveChapterStoryTime({
    previous: { storyDayIndex: 3 },
    claimed: { storyDayIndex: 6, interval: null },
  });
  assert.equal(result.storyDayIndex, 6);
  assert.equal(result.receipt, null);
  assert.equal(result.issue.code, "STORY_INTERVAL_INVALID");
  assert.equal(result.issue.severity, "warning");
});
