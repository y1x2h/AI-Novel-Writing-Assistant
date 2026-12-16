const test = require("node:test");
const assert = require("node:assert/strict");

const {
  assertForecastRequestShape,
  assignForecastBranchIds,
  computeForecastContextFingerprint,
  normalizeForecastBeats,
} = require("../dist/modules/narrativeForecast/domain/forecastPlan.js");
const {
  narrativeForecastPrompt,
} = require("../dist/prompting/prompts/novel/narrativeForecast.prompts.js");
const {
  narrativeForecastModelOutputSchema,
} = require("@ai-novel/shared/types/narrativeForecast");
const { listRegisteredPromptAssets } = require("../dist/prompting/registry.js");

function branchDraft(overrides = {}) {
  return {
    title: "提前摊牌",
    premise: "主角没有交出信物，而是当场揭穿对方，两人的合作关系提前破裂。",
    beats: [{ chapter: 4, summary: "主角临时反悔，拒绝交出信物。" }],
    characterDecisions: [{ character: "主角", decision: "选择当场摊牌。" }],
    projectedChanges: {
      characters: ["主角被视作不可信"],
      relationships: ["与搭档决裂"],
      world: [],
      hooks: [],
    },
    risks: [{ kind: "canon_conflict", description: "第 3 章已经交代信物必须交回宗门。" }],
    uncertainties: ["宗门是否会立刻追责"],
    intentRationale: "这条分支检验提前摊牌会把关系推到什么程度。",
    ...overrides,
  };
}

function promptInput(overrides = {}) {
  return {
    novelTitle: "测试之书",
    genreLabel: "仙侠",
    bookPositioning: "长线复仇",
    divergence: "如果主角当场摊牌",
    baseChapter: 3,
    horizon: 4,
    branchCount: 2,
    storyTimeLabel: "第 3 章傍晚",
    characterDigest: "- 主角（protagonist）",
    recentChapterDigest: "第 3 章《交物》：主角拿到信物。",
    openHookDigest: "- 信物来历（open｜high）：还没有人解释信物是谁留下的。",
    ...overrides,
  };
}

test("request shape accepts the supported window and rejects out-of-range requests", () => {
  assert.doesNotThrow(() => assertForecastRequestShape({ branchCount: 2, horizon: 3, baseChapter: 0 }));
  assert.doesNotThrow(() => assertForecastRequestShape({ branchCount: 4, horizon: 8, baseChapter: 12 }));
  assert.throws(() => assertForecastRequestShape({ branchCount: 1, horizon: 4, baseChapter: 0 }), /分支数量/);
  assert.throws(() => assertForecastRequestShape({ branchCount: 5, horizon: 4, baseChapter: 0 }), /分支数量/);
  assert.throws(() => assertForecastRequestShape({ branchCount: 3, horizon: 2, baseChapter: 0 }), /推演跨度/);
  assert.throws(() => assertForecastRequestShape({ branchCount: 3, horizon: 9, baseChapter: 0 }), /推演跨度/);
  assert.throws(() => assertForecastRequestShape({ branchCount: 3, horizon: 4, baseChapter: -1 }), /基准章节/);
});

test("beats are clamped into the forecast window and deduplicated per chapter", () => {
  const beats = normalizeForecastBeats(
    [
      { chapter: 2, summary: "越界靠前" },
      { chapter: 6, summary: "第一个第六章" },
      { chapter: 6, summary: "重复的第六章" },
      { chapter: 99, summary: "越界靠后" },
    ],
    { baseChapter: 3, horizon: 4 },
  );
  assert.deepEqual(beats.map((beat) => beat.chapter), [4, 6, 7]);
  assert.equal(beats.find((beat) => beat.chapter === 6).summary, "第一个第六章");
  assert.equal(beats.find((beat) => beat.chapter === 4).summary, "越界靠前");
});

test("branch ids are assigned by model order and stay stable for the same output", () => {
  const drafts = [branchDraft(), branchDraft({ title: "隐忍收线", beats: [{ chapter: 11, summary: "转向长线" }] })];
  const first = assignForecastBranchIds(drafts, { baseChapter: 3, horizon: 4 });
  const second = assignForecastBranchIds(drafts, { baseChapter: 3, horizon: 4 });
  assert.deepEqual(first.map((branch) => branch.branchId), ["branch-1", "branch-2"]);
  assert.deepEqual(second.map((branch) => branch.branchId), ["branch-1", "branch-2"]);
  assert.equal(first[1].beats[0].chapter, 7);
  assert.equal(first[1].title, "隐忍收线");
});

test("context fingerprint is deterministic and reacts to divergence and context changes", () => {
  const base = {
    novelId: "novel-1",
    divergence: "如果主角当场摊牌",
    branchCount: 3,
    horizon: 4,
    baseChapter: 3,
    contextText: "第 3 章《交物》：主角拿到信物。",
  };
  const fingerprint = computeForecastContextFingerprint(base);
  assert.equal(fingerprint, computeForecastContextFingerprint({ ...base }));
  assert.equal(fingerprint.length, 32);
  assert.notEqual(fingerprint, computeForecastContextFingerprint({ ...base, divergence: "如果主角交回信物" }));
  assert.notEqual(
    fingerprint,
    computeForecastContextFingerprint({ ...base, contextText: "第 3 章《交物》：主角丢失信物。" }),
  );
});

test("the forecast prompt is registered with the product prompt catalog", () => {
  const registered = listRegisteredPromptAssets();
  const asset = registered.find((item) => item.id === "novel.narrative.forecast");
  assert.ok(asset, "novel.narrative.forecast must be registered");
  assert.equal(asset.version, "v1");
  assert.equal(asset.mode, "structured");
});

test("model output accepts string chapter numbers and alias risk kinds", () => {
  const parsed = narrativeForecastModelOutputSchema.parse({
    branches: [
      branchDraft({
        beats: [{ chapter: "第5章", summary: "主角拒绝交出信物。" }],
        risks: [{ kind: "正史冲突", description: "与已写章节冲突。" }],
        projectedChanges: { characters: ["主角被孤立"] },
      }),
      branchDraft({ beats: [{ chapter: 6, summary: "主角交出信物。" }] }),
    ],
  });
  assert.equal(parsed.branches[0].beats[0].chapter, 5);
  assert.equal(parsed.branches[0].risks[0].kind, "canon_conflict");
  assert.deepEqual(parsed.branches[0].projectedChanges.relationships, []);
  assert.deepEqual(parsed.branches[0].projectedChanges.hooks, []);
});

test("prompt post validation rejects wrong branch counts and out-of-window beats", () => {
  const valid = narrativeForecastModelOutputSchema.parse({
    branches: [branchDraft(), branchDraft({ title: "第二条" })],
  });
  assert.doesNotThrow(() => narrativeForecastPrompt.postValidate(valid, promptInput()));

  const wrongCount = {
    branches: narrativeForecastModelOutputSchema.parse({
      branches: [branchDraft(), branchDraft({ title: "第二条" })],
    }).branches.slice(0, 1),
  };
  assert.throws(
    () => narrativeForecastPrompt.postValidate(wrongCount, promptInput()),
    /需要 2 条分支/,
  );

  const outOfWindow = narrativeForecastModelOutputSchema.parse({
    branches: [
      branchDraft({ beats: [{ chapter: 90, summary: "完全越界" }] }),
      branchDraft({ title: "第二条" }),
    ],
  });
  assert.throws(
    () => narrativeForecastPrompt.postValidate(outOfWindow, promptInput()),
    /节拍全部落在/,
  );
});
