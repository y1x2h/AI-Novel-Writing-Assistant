const test = require("node:test");
const assert = require("node:assert/strict");

const {
  payoffLedgerSyncPrompt,
  outlinePayoffLedgerSyncPrompt,
} = require("../dist/prompting/prompts/payoff/payoffLedgerSync.prompts.js");

function item(overrides = {}) {
  return {
    ledgerKey: "book_contract.chapter10Payoff",
    title: "主角完成第一轮反压",
    summary: "第 10 章要兑现第一轮反压。",
    scopeType: "book",
    currentStatus: "pending_payoff",
    targetStartChapterOrder: 4,
    targetEndChapterOrder: 10,
    firstSeenChapterOrder: 1,
    lastTouchedChapterOrder: 6,
    sourceRefs: [{
      kind: "major_payoff",
      refId: "book_contract.chapter10Payoff",
      refLabel: "第 10 章阶段回报",
      chapterOrder: 1,
    }],
    evidence: [{ summary: "第 6 章已经埋下反压线索。", chapterOrder: 6 }],
    riskSignals: [],
    statusReason: "尚未进入兑现章。",
    confidence: 0.8,
    ...overrides,
  };
}

const postValidate = payoffLedgerSyncPrompt.postValidate;

test("withdrawn payoff must state which author plan it replaces", () => {
  assert.throws(
    () => postValidate({ items: [item({ currentStatus: "superseded", statusReason: null })] }, {}),
    /必须用 statusReason 写明/,
  );
});

test("withdrawn payoff cannot keep a payoff chapter", () => {
  assert.throws(
    () => postValidate({
      items: [item({
        currentStatus: "superseded",
        statusReason: "作者重写了第 10 章阶段回报。",
        payoffChapterOrder: 10,
      })],
    }, {}),
    /不能同时填写兑现章节/,
  );
});

test("withdrawn payoff with a stated reason is accepted", () => {
  const output = postValidate({
    items: [item({
      currentStatus: "superseded",
      statusReason: "作者重写了第 10 章阶段回报，这条旧承诺退出执行义务。",
    })],
  }, {});

  assert.equal(output.items[0].currentStatus, "superseded");
});

test("outline variant keeps the same withdrawal contract", () => {
  assert.throws(
    () => outlinePayoffLedgerSyncPrompt.postValidate({ items: [item({ currentStatus: "superseded", statusReason: null })] }, {}),
    /必须用 statusReason 写明/,
  );
});
