const test = require("node:test");
const assert = require("node:assert/strict");

const {
  computeAuthorEditScope,
  resolveAuthorEditInvalidations,
  toAuthorEditScopeRecord,
  parseAuthorEditScopeRecord,
  isStructuralAuthorEdit,
} = require("../dist/services/novel/chapterEditor/domain/authorEditScope.js");
const {
  buildChapterChangeReport,
} = require("../dist/app/director/workspace/chapterChangeReport.js");
const {
  buildChapterArtifactContentHash,
} = require("../dist/services/novel/runtime/artifactSync/contracts");

function chapterBody(paragraphs) {
  return paragraphs.join("\n");
}

const LONG_CHAPTER = chapterBody([
  "林晚把茶盏轻轻放回桌面，没有当场拆穿他的谎言，只顺口问起了城东旧宅的钥匙，语气轻得像在问今夜的雨会不会停。",
  "窗外的雨敲在瓦上，节奏很乱。她数着自己的呼吸，看他把手心里的汗一点一点擦干净，又把袖子放回原位，装作什么都没发生。",
  "他忽然笑起来，说那把钥匙早就丢了。她知道这是假话，因为昨天她还看见铜钥匙挂在他腰间，随着他转身的动作轻轻晃动。",
  "两个人就这样坐到更漏将尽，谁也没有先起身。灯芯烧得只剩一截短黑，桌面上积了一层薄薄的蜡泪，映出两人的影子。",
  "林晚起身去添灯油，回来时桌上多了一张字条，只有三个字：别去西厢。字迹很急，末笔拖出很长的墨痕，像是写的人手在抖。",
  "她把字条折好收进袖中，没有问这张纸是谁送来的，也没有抬眼看他，只把新添的灯推向桌子中间，让光照亮两个人的脸。",
  "更鼓敲过三下，院里的鸡叫了第一声。林晚起身理了理衣角，把椅背推回原处，动作很轻，像怕惊动什么还没说出口的话。",
  "他送到门口，只说路上小心。她答了一声好，没有再回头，也没有告诉他，其实她已经把那把铜钥匙握在手心里一整夜。",
  "巷口的水洼里落着一片被雨打湿的槐花，她绕开它，走进清晨的雾里，直到整条巷子只剩下她自己的脚步声。",
]);

const REWRITTEN_CHAPTER = chapterBody([
  "天亮之前，林晚已经离开了城东旧宅，把铜钥匙埋进后院的梨树下，连土都仔细拍平，看不出翻动过的痕迹。",
  "她不再追问那个雨夜发生了什么，只带走桌上那张写着三个字的字条，别的什么都没有留下，也没有回头。",
  "出城的路比想象中安静，守门的兵丁换了人，没有人认得她，连路引都只是随手扫了一眼就放她过去。",
  "她回头看了一眼城楼，把斗笠压低，决定从此不再回西厢，也不再等任何人把话说完，脚步一直没有停。",
  "马车在午后过了第一个驿站，她终于把袖中的字条展开又收起，然后掀开车帘，让风把最后一句话吹散。",
]);

test("identical bodies and line-ending-only changes never count as an author edit", () => {
  assert.equal(computeAuthorEditScope("同一段正文", "同一段正文").level, "none");
  assert.equal(computeAuthorEditScope("第一行\r\n第二行", "第一行\n第二行").level, "none");
  assert.equal(computeAuthorEditScope("", "").level, "none");
  assert.deepEqual(resolveAuthorEditInvalidations(computeAuthorEditScope("A", "A")), []);
});

test("a small typo stays a polish and only invalidates chapter-level material", () => {
  const before = LONG_CHAPTER.replace("节奏很乱", "节奏很慢");
  const scope = computeAuthorEditScope(before, LONG_CHAPTER);
  assert.equal(scope.level, "polish");
  assert.equal(scope.changedChars, 1);
  assert.equal(scope.changedRanges.length, 1);
  const invalidated = resolveAuthorEditInvalidations(scope);
  assert.ok(invalidated.includes("chapter_summary"));
  assert.ok(invalidated.includes("chapter_timeline"));
  assert.equal(invalidated.includes("later_chapters"), false);
});

test("two small far-apart edits do not become a structural rewrite", () => {
  const lines = [];
  for (let index = 0; index < 12; index += 1) {
    lines.push(`第 ${index + 1} 段：雨声压着屋脊，她把烛芯剔短了一寸，等他先说出那个名字。`);
  }
  const before = chapterBody(lines);
  const edited = [...lines];
  edited[0] = edited[0].replace("一寸", "两寸");
  edited[11] = edited[11].replace("那个名字", "那件事");
  const scope = computeAuthorEditScope(before, chapterBody(edited));
  assert.equal(scope.changedRanges.length, 2);
  assert.equal(scope.changedChars, 4);
  assert.equal(scope.level, "polish");
  assert.equal(toAuthorEditScopeRecord(scope).changedRangeCount, 2);
});

test("a large rewrite is structural and also invalidates later-chapter material", () => {
  const scope = computeAuthorEditScope(LONG_CHAPTER, REWRITTEN_CHAPTER);
  assert.equal(scope.level, "structural");
  assert.ok(isStructuralAuthorEdit(scope));
  assert.ok(scope.changedChars >= 400);
  assert.deepEqual(resolveAuthorEditInvalidations(scope), [
    "chapter_summary",
    "state_snapshot",
    "foreshadow_ledger",
    "chapter_timeline",
    "character_resources",
    "later_chapters",
  ]);
});

test("changed ranges stay on valid character boundaries and never split a surrogate pair", () => {
  const scope = computeAuthorEditScope("A😀B", "A😁B");
  assert.equal(scope.changedRanges.length, 1);
  const { start, end } = scope.changedRanges[0];
  assert.equal("A😁B".slice(start, end), "😁");
  assert.equal(scope.changedChars, 2);
  assert.equal(scope.level, "polish");
});

test("pure deletion keeps the invalidation but reports no range in the saved text", () => {
  const before = chapterBody(["保留的第一段", "将被删掉的第二段", "保留的第三段"]);
  const after = chapterBody(["保留的第一段", "保留的第三段"]);
  const scope = computeAuthorEditScope(before, after);
  assert.equal(scope.level, "polish");
  assert.equal(scope.changedRanges.length, 0);
  assert.ok(scope.changedChars > 0);
});

test("scope records round-trip through the sync metadata and reject unknown shapes", () => {
  const scope = computeAuthorEditScope(LONG_CHAPTER, `${LONG_CHAPTER}\n她终于说出了那个名字。`);
  const record = toAuthorEditScopeRecord(scope);
  assert.ok(record);
  const parsed = parseAuthorEditScopeRecord(JSON.stringify({ novelId: "novel-1", editScope: record }));
  assert.deepEqual(parsed, record);
  assert.equal(toAuthorEditScopeRecord(computeAuthorEditScope("同一段", "同一段")), null);
  assert.equal(parseAuthorEditScopeRecord(null), null);
  assert.equal(parseAuthorEditScopeRecord("not-json"), null);
  assert.equal(parseAuthorEditScopeRecord(JSON.stringify({ novelId: "novel-1" })), null);
  assert.equal(parseAuthorEditScopeRecord(JSON.stringify({ editScope: { level: "unknown", changedChars: 3 } })), null);
  const filtered = parseAuthorEditScopeRecord(JSON.stringify({
    editScope: { level: "local", changedChars: 120, changeRatio: 0.2, changedRangeCount: 2, invalidated: ["chapter_summary", "not_a_target"] },
  }));
  assert.deepEqual(filtered.invalidated, ["chapter_summary"]);
});

test("chapter change report exposes the author edit scope and its review state", () => {
  const content = LONG_CHAPTER;
  const contentHash = buildChapterArtifactContentHash(content);
  const now = new Date("2026-12-12T10:00:00.000Z");
  const editScope = {
    level: "structural",
    changedChars: 900,
    changeRatio: 0.62,
    changedRangeCount: 3,
    invalidated: ["chapter_summary", "state_snapshot", "foreshadow_ledger", "chapter_timeline", "character_resources", "later_chapters"],
  };
  const report = (status) => buildChapterChangeReport({
    novelId: "novel-1",
    chapter: { id: "ch-1", order: 3, title: "第三章", content, humanEditedAt: now, updatedAt: now },
    summaryText: null,
    snapshot: null,
    checkpoints: [{
      contentHash,
      artifactType: "manual_chapter_sync:v1",
      status,
      sourceStage: null,
      metadataJson: JSON.stringify({ novelId: "novel-1", chapterId: "ch-1", contentHash, revision: "rev-1", editScope }),
    }],
    payoffItems: [],
    resourceItems: [],
    dialogueInfluences: [],
  });

  const refreshed = report("succeeded");
  assert.equal(refreshed.syncStatus, "complete");
  assert.equal(refreshed.authorEdit.level, "structural");
  assert.equal(refreshed.authorEdit.reviewStatus, "refreshed");
  assert.equal(refreshed.authorEdit.changedChars, 900);
  assert.ok(refreshed.authorEdit.invalidated.includes("later_chapters"));

  const syncing = report("pending");
  assert.equal(syncing.syncStatus, "syncing");
  assert.equal(syncing.authorEdit.reviewStatus, "pending");

  const stale = report("superseded");
  assert.equal(stale.syncStatus, "partial");
  assert.equal(stale.authorEdit.reviewStatus, "needs_review");
  assert.match(stale.syncStatusMessage, /后续章节连续性/);
});

test("legacy sync metadata without an edit scope keeps the previous report shape", () => {
  const content = "他关上了门。";
  const contentHash = buildChapterArtifactContentHash(content);
  const report = buildChapterChangeReport({
    novelId: "novel-1",
    chapter: { id: "ch-2", order: 1, title: "第一章", content, humanEditedAt: null, updatedAt: new Date("2026-12-12T10:00:00.000Z") },
    summaryText: null,
    snapshot: null,
    checkpoints: [{ contentHash, artifactType: "manual_chapter_sync:v1", status: "succeeded", sourceStage: null }],
    payoffItems: [],
    resourceItems: [],
    dialogueInfluences: [],
  });
  assert.equal(report.authorEdit, null);
  assert.equal(report.syncStatus, "complete");
});
