const test = require("node:test");
const assert = require("node:assert/strict");

const {
  assertReviewIssueEvidence,
  normalizeReviewEvidenceText,
  orderReviewIssuesByDisposition,
  resolveReviewIssueDisposition,
} = require("../dist/services/audit/reviewIssueEvidence.js");
const { reviewIssueSchema, fullAuditOutputSchema } = require("../dist/services/audit/auditSchemas.js");
const { auditChapterPrompt } = require("../dist/prompting/prompts/audit/audit.prompts.js");
const { chapterReviewPrompt } = require("../dist/prompting/prompts/novel/review.prompts.js");

const CONTENT = "他推开门，雨声压了下来。桌上那封未拆的信还在，火漆已经裂开。";

function issue(overrides = {}) {
  return {
    severity: "high",
    category: "coherence",
    evidence: "主角明知信已裂开却当作没看见。",
    fixSuggestion: "补一句他看到裂口后的即时反应。",
    ...overrides,
  };
}

test("blocking issue without a quoted line is rejected", () => {
  assert.throws(
    () => assertReviewIssueEvidence([issue({ disposition: "blocking", ruleBasis: "continuity" })], CONTENT),
    /必须同时给出正文原文摘录/,
  );
});

test("quoted line must exist in the chapter, ignoring spacing and punctuation", () => {
  assert.throws(
    () => assertReviewIssueEvidence(
      [issue({ disposition: "blocking", ruleBasis: "continuity", quote: "桌上那封信已经被他自己拆开了。" })],
      CONTENT,
    ),
    /在正文中找不到/,
  );
  assert.doesNotThrow(() => assertReviewIssueEvidence(
    [issue({ disposition: "blocking", ruleBasis: "continuity", quote: "桌上那封未拆的信还在，火漆已经裂开" })],
    CONTENT,
  ));
  assert.doesNotThrow(() => assertReviewIssueEvidence(
    [issue({ disposition: "advisory", quote: "他推开门 雨声压了下来" })],
    CONTENT,
  ));
});

test("blocking issues cannot rely on author taste", () => {
  assert.throws(
    () => assertReviewIssueEvidence(
      [issue({ disposition: "blocking", ruleBasis: "author_taste", quote: "桌上那封未拆的信还在" })],
      CONTENT,
    ),
    /作者口味/,
  );
  assert.doesNotThrow(() => assertReviewIssueEvidence(
    [issue({ disposition: "advisory", ruleBasis: "author_taste", quote: "桌上那封未拆的信还在" })],
    CONTENT,
  ));
});

test("observation issues stay free of quoting duties", () => {
  assert.doesNotThrow(() => assertReviewIssueEvidence([issue({ disposition: "observation", severity: "low" })], CONTENT));
});

test("disposition falls back to severity only for ordering", () => {
  assert.equal(resolveReviewIssueDisposition({ severity: "critical" }), "blocking");
  assert.equal(resolveReviewIssueDisposition({ severity: "medium" }), "advisory");
  assert.equal(resolveReviewIssueDisposition({ severity: "low" }), "observation");
  assert.equal(resolveReviewIssueDisposition({ severity: "critical", disposition: "observation" }), "observation");
  const ordered = orderReviewIssuesByDisposition([
    { severity: "low", disposition: "observation" },
    { severity: "high", disposition: "blocking" },
    { severity: "medium", disposition: "advisory" },
    { severity: "high" },
  ]);
  assert.deepEqual(ordered.map((item) => item.disposition ?? "derived"), ["blocking", "derived", "advisory", "observation"]);
});

test("review issue schema accepts agent synonyms and empty optional quotes", () => {
  const parsed = reviewIssueSchema.parse(issue({ disposition: "must_fix", ruleBasis: "taste", quote: "  " }));
  assert.equal(parsed.disposition, "blocking");
  assert.equal(parsed.ruleBasis, "author_taste");
  assert.equal(parsed.quote, undefined);
  assert.equal(normalizeReviewEvidenceText("火漆，已经裂开！"), normalizeReviewEvidenceText("火漆已经裂开"));
});

test("both review prompts enforce the same evidence contract", () => {
  const output = { issues: [issue({ disposition: "blocking", ruleBasis: "continuity", quote: "火漆已经裂开" })] };
  assert.doesNotThrow(() => auditChapterPrompt.postValidate(output, { content: CONTENT }, {}));
  assert.doesNotThrow(() => chapterReviewPrompt.postValidate(output, { content: CONTENT }, {}));
  const invalid = { issues: [issue({ disposition: "blocking", ruleBasis: "continuity", quote: "信纸上写着别人的名字" })] };
  assert.throws(() => auditChapterPrompt.postValidate(invalid, { content: CONTENT }, {}), /在正文中找不到/);
  assert.throws(() => chapterReviewPrompt.postValidate(invalid, { content: CONTENT }, {}), /在正文中找不到/);
  assert.doesNotThrow(() => fullAuditOutputSchema.parse(output));
});
