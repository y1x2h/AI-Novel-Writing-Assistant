/**
 * Deterministic author-edit scope contract.
 *
 * After a manual save the author's own prose is the only source of truth, so derived material
 * (summary, state snapshot, foreshadow progress, chapter timeline, resource ledger) has to be
 * re-verified instead of silently reused. This module only measures what the author changed and
 * declares what became stale; it never rewrites prose and never calls a model.
 */

export type AuthorEditScopeLevel = "none" | "polish" | "local" | "structural";

/** Derived material that must be re-verified after the chapter body changed. */
export type AuthorEditInvalidationTarget =
  | "chapter_summary"
  | "state_snapshot"
  | "foreshadow_ledger"
  | "chapter_timeline"
  | "character_resources"
  | "later_chapters";

export interface AuthorEditChangedRange {
  /** Offsets in the saved (after) text measured in UTF-16 code units. */
  start: number;
  end: number;
}

export interface AuthorEditScope {
  level: AuthorEditScopeLevel;
  changedChars: number;
  changeRatio: number;
  changedRanges: AuthorEditChangedRange[];
}

/** Compact machine record persisted with the manual sync obligation. */
export interface AuthorEditScopeRecord {
  level: Exclude<AuthorEditScopeLevel, "none">;
  changedChars: number;
  changeRatio: number;
  changedRangeCount: number;
  invalidated: AuthorEditInvalidationTarget[];
}

const POLISH_MAX_CHARS = 80;
const POLISH_MAX_RATIO = 0.05;
const LOCAL_MAX_RATIO = 0.3;
/** Below this size even a full rewrite stays chapter-local: the book-level picture cannot shift much. */
const STRUCTURAL_MIN_CHARS = 400;
const DIFF_LINE_PRODUCT_LIMIT = 200_000;

const CHAPTER_DERIVED_TARGETS: readonly AuthorEditInvalidationTarget[] = [
  "chapter_summary",
  "state_snapshot",
  "foreshadow_ledger",
  "chapter_timeline",
  "character_resources",
];

interface TextWindow {
  beforeLen: number;
  afterLen: number;
  afterStart: number;
  afterEnd: number;
}

function normalizeText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\r\n?/g, "\n");
}

function isHighSurrogate(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

/** The changed character window of one block, never split inside a surrogate pair. */
function measureWindow(beforeText: string, afterText: string): TextWindow {
  const maxPrefix = Math.min(beforeText.length, afterText.length);
  let prefix = 0;
  while (prefix < maxPrefix && beforeText.charAt(prefix) === afterText.charAt(prefix)) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(beforeText.length - prefix, afterText.length - prefix);
  while (
    suffix < maxSuffix
    && beforeText.charAt(beforeText.length - 1 - suffix) === afterText.charAt(afterText.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (isHighSurrogate(afterText, prefix - 1)) prefix -= 1;
  if (isLowSurrogate(afterText, afterText.length - suffix)) suffix -= 1;
  return {
    beforeLen: beforeText.length - prefix - suffix,
    afterLen: afterText.length - prefix - suffix,
    afterStart: prefix,
    afterEnd: afterText.length - suffix,
  };
}

function joinedText(lines: readonly string[], from: number, to: number): string {
  return to <= from ? "" : lines.slice(from, to).join("\n");
}

function lineStartOffsets(lines: readonly string[]): number[] {
  const offsets: number[] = [0];
  for (let index = 0; index < lines.length; index += 1) {
    offsets.push(offsets[index] + lines[index].length + 1);
  }
  return offsets;
}

interface LineMatch {
  before: number;
  after: number;
}

/** Longest common subsequence over the trimmed middle lines; capped so a huge rewrite degrades to one block. */
function matchLines(beforeLines: readonly string[], afterLines: readonly string[]): LineMatch[] | null {
  if (beforeLines.length * afterLines.length > DIFF_LINE_PRODUCT_LIMIT) return null;
  const beforeCount = beforeLines.length;
  const afterCount = afterLines.length;
  const table: number[][] = Array.from({ length: beforeCount + 1 }, () => new Array<number>(afterCount + 1).fill(0));
  for (let before = beforeCount - 1; before >= 0; before -= 1) {
    for (let after = afterCount - 1; after >= 0; after -= 1) {
      table[before][after] = beforeLines[before] === afterLines[after]
        ? table[before + 1][after + 1] + 1
        : Math.max(table[before + 1][after], table[before][after + 1]);
    }
  }
  const matches: LineMatch[] = [];
  let before = 0;
  let after = 0;
  while (before < beforeCount && after < afterCount) {
    if (beforeLines[before] === afterLines[after]) {
      matches.push({ before, after });
      before += 1;
      after += 1;
    } else if (table[before + 1][after] >= table[before][after + 1]) {
      before += 1;
    } else {
      after += 1;
    }
  }
  return matches;
}

interface ChangedBlock {
  beforeFrom: number;
  beforeTo: number;
  afterFrom: number;
  afterTo: number;
}

function collectChangedBlocks(
  beforeLines: readonly string[],
  afterLines: readonly string[],
  matches: LineMatch[] | null,
): ChangedBlock[] {
  if (!matches) {
    return [{ beforeFrom: 0, beforeTo: beforeLines.length, afterFrom: 0, afterTo: afterLines.length }];
  }
  const blocks: ChangedBlock[] = [];
  let beforeCursor = 0;
  let afterCursor = 0;
  for (const boundary of [...matches, { before: beforeLines.length, after: afterLines.length }]) {
    if (boundary.before > beforeCursor || boundary.after > afterCursor) {
      blocks.push({
        beforeFrom: beforeCursor,
        beforeTo: boundary.before,
        afterFrom: afterCursor,
        afterTo: boundary.after,
      });
    }
    beforeCursor = boundary.before + 1;
    afterCursor = boundary.after + 1;
  }
  return blocks;
}

/** Measures the author's change against the previously saved body. Unselected text is never rewritten. */
export function computeAuthorEditScope(
  before: string | null | undefined,
  after: string | null | undefined,
): AuthorEditScope {
  const beforeText = normalizeText(before);
  const afterText = normalizeText(after);
  if (beforeText === afterText) {
    return { level: "none", changedChars: 0, changeRatio: 0, changedRanges: [] };
  }

  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  let prefixLines = 0;
  while (
    prefixLines < beforeLines.length
    && prefixLines < afterLines.length
    && beforeLines[prefixLines] === afterLines[prefixLines]
  ) {
    prefixLines += 1;
  }
  let suffixLines = 0;
  while (
    suffixLines < beforeLines.length - prefixLines
    && suffixLines < afterLines.length - prefixLines
    && beforeLines[beforeLines.length - 1 - suffixLines] === afterLines[afterLines.length - 1 - suffixLines]
  ) {
    suffixLines += 1;
  }

  const beforeMiddle = beforeLines.slice(prefixLines, beforeLines.length - suffixLines);
  const afterMiddle = afterLines.slice(prefixLines, afterLines.length - suffixLines);
  const blocks = collectChangedBlocks(beforeMiddle, afterMiddle, matchLines(beforeMiddle, afterMiddle));

  const offsets = lineStartOffsets(afterLines);
  const changedRanges: AuthorEditChangedRange[] = [];
  let changedChars = 0;
  for (const block of blocks) {
    const window = measureWindow(
      joinedText(beforeMiddle, block.beforeFrom, block.beforeTo),
      joinedText(afterMiddle, block.afterFrom, block.afterTo),
    );
    changedChars += Math.max(window.beforeLen, window.afterLen);
    if (window.afterLen <= 0) continue;
    const blockStart = offsets[prefixLines + block.afterFrom];
    changedRanges.push({ start: blockStart + window.afterStart, end: blockStart + window.afterEnd });
  }
  if (changedChars === 0) {
    return { level: "none", changedChars: 0, changeRatio: 0, changedRanges: [] };
  }

  const changeRatio = Math.min(1, changedChars / Math.max(1, afterText.length));
  return { level: resolveAuthorEditLevel(changedChars, changeRatio), changedChars, changeRatio, changedRanges };
}

function resolveAuthorEditLevel(changedChars: number, changeRatio: number): AuthorEditScopeLevel {
  if (changedChars === 0) return "none";
  if (changedChars <= POLISH_MAX_CHARS || changeRatio <= POLISH_MAX_RATIO) return "polish";
  if (changeRatio <= LOCAL_MAX_RATIO || changedChars < STRUCTURAL_MIN_CHARS) return "local";
  return "structural";
}

/** Chapter-level derived material always needs re-verification; only a large rewrite reaches later chapters. */
export function resolveAuthorEditInvalidations(scope: AuthorEditScope): AuthorEditInvalidationTarget[] {
  if (scope.level === "none") return [];
  return scope.level === "structural"
    ? [...CHAPTER_DERIVED_TARGETS, "later_chapters"]
    : [...CHAPTER_DERIVED_TARGETS];
}

export function isStructuralAuthorEdit(scope: AuthorEditScope): boolean {
  return scope.level === "structural";
}

export function toAuthorEditScopeRecord(scope: AuthorEditScope): AuthorEditScopeRecord | null {
  if (scope.level === "none") return null;
  return {
    level: scope.level,
    changedChars: scope.changedChars,
    changeRatio: Math.round(scope.changeRatio * 1000) / 1000,
    changedRangeCount: Math.max(1, scope.changedRanges.length),
    invalidated: resolveAuthorEditInvalidations(scope),
  };
}

/** Reads the record back from a manual sync payload; unknown or legacy shapes never throw. */
export function parseAuthorEditScopeRecord(metadataJson: string | null | undefined): AuthorEditScopeRecord | null {
  if (!metadataJson) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(metadataJson);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const raw = (payload as { editScope?: unknown }).editScope;
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<AuthorEditScopeRecord>;
  if (candidate.level !== "polish" && candidate.level !== "local" && candidate.level !== "structural") return null;
  const changedChars = Number(candidate.changedChars);
  if (!Number.isFinite(changedChars) || changedChars <= 0) return null;
  const changeRatio = Number(candidate.changeRatio);
  const changedRangeCount = Number(candidate.changedRangeCount);
  const invalidated = Array.isArray(candidate.invalidated)
    ? candidate.invalidated.filter((target): target is AuthorEditInvalidationTarget => (
      CHAPTER_DERIVED_TARGETS.includes(target as AuthorEditInvalidationTarget) || target === "later_chapters"
    ))
    : resolveAuthorEditInvalidations({ level: candidate.level, changedChars, changeRatio: 0, changedRanges: [] });
  return {
    level: candidate.level,
    changedChars,
    changeRatio: Number.isFinite(changeRatio) ? Math.min(1, Math.max(0, changeRatio)) : 0,
    changedRangeCount: Number.isFinite(changedRangeCount) && changedRangeCount > 0 ? Math.floor(changedRangeCount) : 1,
    invalidated: [...new Set(invalidated)],
  };
}
