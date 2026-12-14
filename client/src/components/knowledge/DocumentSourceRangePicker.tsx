import UiText from "@/components/i18n/LocalizedText";
import { formatNumber, i18n as uiI18n, useTranslation as useUiTranslation, toUiText as uiTextValue } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import type { DocumentChapter, DocumentSourceRange } from "@ai-novel/shared/types/knowledge";
import { buildRecommendedSourceRangeForGoal } from "@ai-novel/shared/utils/bookAnalysisCoverage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import SelectControl from "@/components/common/SelectControl";

type RangeMode = "full" | "chapter" | "chars";

interface DocumentSourceRangePickerProps {
  selectedRange: DocumentSourceRange | null;
  sourceChapters: DocumentChapter[];
  sourceCharCount: number;
  sourceSelected: boolean;
  chaptersRequested: boolean;
  chaptersLoading: boolean;
  chaptersError?: string;
  onRangeChange: (range: DocumentSourceRange | null) => void;
  onRequestChapters: () => void;
  /** 可选：只允许在该章节区间内选择，例如拆书已覆盖的章节范围。 */
  rangeBounds?: DocumentSourceRange | null;
  /** 可选：限制范围时「全文」入口的展示名。 */
  fullRangeLabel?: string;
}

const CHAR_PRESETS = [50_000, 100_000, 200_000];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseCharInput(input: string): number | null {
  const normalized = input.trim().toLowerCase().replace(/,/g, "");
  if (!normalized) {
    return null;
  }
  const match = normalized.match(/^(\d+(?:\.\d+)?)(k|万)?$/);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value)) {
    return null;
  }
  const unit = match[2];
  if (unit === "万") {
    return Math.round(value * 10_000);
  }
  if (unit === "k") {
    return Math.round(value * 1_000);
  }
  return Math.round(value);
}

function shortTitle(title: string): string {
  return title.length > 12 ? `${title.slice(0, 12)}...` : title;
}

function sortChapters(chapters: DocumentChapter[]): DocumentChapter[] {
  return [...chapters].sort((a, b) => a.chapterIndex - b.chapterIndex);
}

function findChapterByIndex(chapters: DocumentChapter[], chapterIndex: number): DocumentChapter | undefined {
  return chapters.find((chapter) => chapter.chapterIndex === chapterIndex);
}

function mapCharRangeToChapterRange(
  chapters: DocumentChapter[],
  rangeStartOffset: number,
  rangeCharCount: number,
  startInput: string,
  endInput: string,
): DocumentSourceRange | null {
  if (chapters.length <= 1 || rangeCharCount <= 0) {
    return null;
  }
  const parsedStart = parseCharInput(startInput);
  const parsedEnd = parseCharInput(endInput);
  if (parsedStart === null || parsedEnd === null) {
    return null;
  }
  const startOffset = rangeStartOffset + clamp(parsedStart, 0, rangeCharCount);
  const endOffset = rangeStartOffset + clamp(parsedEnd, 0, rangeCharCount);
  if (endOffset <= startOffset) {
    return null;
  }

  const last = chapters[chapters.length - 1];
  const startChapter = chapters.find((chapter) => chapter.endOffset > startOffset) ?? last;
  const endChapter =
    chapters.find((chapter) => chapter.startOffset < endOffset && chapter.endOffset >= endOffset) ?? last;

  if (!last || !startChapter || !endChapter) {
    return null;
  }

  return {
    startChapterIndex: Math.min(startChapter.chapterIndex, endChapter.chapterIndex),
    endChapterIndex: Math.max(startChapter.chapterIndex, endChapter.chapterIndex),
  };
}

function getInitialRange(chapters: DocumentChapter[]): DocumentSourceRange | null {
  const first = chapters[0];
  const last = chapters[chapters.length - 1];
  if (!first || !last) {
    return null;
  }
  return {
    startChapterIndex: first.chapterIndex,
    endChapterIndex: last.chapterIndex,
  };
}

export default function DocumentSourceRangePicker({
  selectedRange,
  sourceChapters,
  sourceCharCount,
  sourceSelected,
  chaptersRequested,
  chaptersLoading,
  chaptersError,
  onRangeChange,
  onRequestChapters,
  rangeBounds,
  fullRangeLabel = "全文",
}: DocumentSourceRangePickerProps) {
  const [mode, setMode] = useState<RangeMode>(selectedRange ? "chapter" : "full");
  const sortedChapters = useMemo(() => sortChapters(sourceChapters), [sourceChapters]);
  const visibleChapters = useMemo(() => {
    if (!rangeBounds) {
      return sortedChapters;
    }
    return sortedChapters.filter(
      (chapter) =>
        chapter.chapterIndex >= rangeBounds.startChapterIndex &&
        chapter.chapterIndex <= rangeBounds.endChapterIndex,
    );
  }, [rangeBounds, sortedChapters]);
  const canUseChapterRange = visibleChapters.length > 1;
  const rangeStartOffset = visibleChapters[0]?.startOffset ?? 0;
  const rangeEndOffset = visibleChapters[visibleChapters.length - 1]?.endOffset ?? sourceCharCount;
  const rangeCharCount = Math.max(0, rangeEndOffset - rangeStartOffset);
  const boundedFullRange = rangeBounds && visibleChapters.length > 0 ? getInitialRange(visibleChapters) : null;
  const selectedStartChapter = selectedRange
    ? findChapterByIndex(sortedChapters, selectedRange.startChapterIndex)
    : undefined;
  const selectedEndChapter = selectedRange
    ? findChapterByIndex(sortedChapters, selectedRange.endChapterIndex)
    : undefined;
  const [charStartInput, setCharStartInput] = useState("0");
  const [charEndInput, setCharEndInput] = useState(() => String(rangeCharCount || sourceCharCount || ""));

  const selectedStartOffset = selectedStartChapter?.startOffset ?? rangeStartOffset;
  const selectedEndOffset = selectedEndChapter?.endOffset ?? rangeEndOffset;
  const selectedCharCount = Math.max(0, selectedEndOffset - selectedStartOffset);
  const selectedStartPosition = selectedStartChapter
    ? visibleChapters.findIndex((chapter) => chapter.chapterIndex === selectedStartChapter.chapterIndex)
    : 0;
  const selectedEndPosition = selectedEndChapter
    ? visibleChapters.findIndex((chapter) => chapter.chapterIndex === selectedEndChapter.chapterIndex)
    : Math.max(0, visibleChapters.length - 1);
  const selectedChapterCount = selectedStartPosition >= 0 && selectedEndPosition >= selectedStartPosition
    ? selectedEndPosition - selectedStartPosition + 1
    : visibleChapters.length;
  const percent = rangeCharCount > 0 ? clamp((selectedCharCount / rangeCharCount) * 100, 0, 100) : 0;
  const barLeft = rangeCharCount > 0
    ? clamp(((selectedStartOffset - rangeStartOffset) / rangeCharCount) * 100, 0, 100)
    : 0;
  const barWidth = rangeCharCount > 0 ? clamp((selectedCharCount / rangeCharCount) * 100, 0, 100 - barLeft) : 0;
  const hasVisibleRange = Boolean(selectedRange && selectedStartChapter && selectedEndChapter);

  useEffect(() => {
    if (!selectedRange && mode !== "full") {
      return;
    }
    setMode(selectedRange ? mode === "chars" ? "chars" : "chapter" : "full");
  }, [selectedRange]);

  useEffect(() => {
    if (mode !== "chars" || !selectedStartChapter || !selectedEndChapter) {
      return;
    }
    setCharStartInput(String(Math.max(0, selectedStartChapter.startOffset - rangeStartOffset)));
    setCharEndInput(String(Math.max(0, selectedEndChapter.endOffset - rangeStartOffset)));
  }, [mode, rangeStartOffset, selectedStartChapter, selectedEndChapter]);

  useEffect(() => {
    if (mode === "full" || selectedRange || !canUseChapterRange) {
      return;
    }
    onRangeChange(getInitialRange(visibleChapters));
  }, [canUseChapterRange, mode, onRangeChange, selectedRange, visibleChapters]);

  const selectMode = (nextMode: RangeMode) => {
    setMode(nextMode);
    if (nextMode === "full") {
      onRangeChange(boundedFullRange);
      return;
    }
    onRequestChapters();
    if (canUseChapterRange && !selectedRange) {
      onRangeChange(getInitialRange(visibleChapters));
    }
  };

  const applyChapterRange = (startChapterIndex: number, endChapterIndex: number) => {
    onRangeChange({
      startChapterIndex: Math.min(startChapterIndex, endChapterIndex),
      endChapterIndex: Math.max(startChapterIndex, endChapterIndex),
    });
  };

  const applyCharRange = (nextStartInput: string, nextEndInput: string) => {
    const nextRange = mapCharRangeToChapterRange(
      visibleChapters,
      rangeStartOffset,
      rangeCharCount,
      nextStartInput,
      nextEndInput,
    );
    if (nextRange) {
      onRangeChange(nextRange);
    }
  };

  const applyChapterPreset = (preset: "first5" | "last5" | "frontThird" | "middleThird" | "backThird") => {
    if (!canUseChapterRange) {
      return;
    }
    const total = visibleChapters.length;
    let startPosition = 0;
    let endPosition = total - 1;
    if (preset === "first5") {
      endPosition = Math.min(total - 1, 4);
    } else if (preset === "last5") {
      startPosition = Math.max(0, total - 5);
    } else if (preset === "frontThird") {
      endPosition = Math.max(0, Math.ceil(total / 3) - 1);
    } else if (preset === "middleThird") {
      startPosition = Math.floor(total / 3);
      endPosition = Math.max(startPosition, Math.ceil((total * 2) / 3) - 1);
    } else if (preset === "backThird") {
      startPosition = Math.floor((total * 2) / 3);
    }
    const start = visibleChapters[startPosition];
    const end = visibleChapters[endPosition];
    if (start && end) {
      applyChapterRange(start.chapterIndex, end.chapterIndex);
    }
  };

  const applyCharPreset = (charCount: number) => {
    const nextStart = "0";
    const nextEnd = String(Math.min(charCount, rangeCharCount || charCount));
    setCharStartInput(nextStart);
    setCharEndInput(nextEnd);
    applyCharRange(nextStart, nextEnd);
  };

  const rangeTitle = hasVisibleRange && selectedStartChapter && selectedEndChapter
    ? `第 ${selectedStartChapter.chapterIndex + 1} 章 ~ 第 ${selectedEndChapter.chapterIndex + 1} 章`
    : fullRangeLabel;
  const rangeDetail = hasVisibleRange
    ? `${selectedChapterCount} 章 · 约 ${formatNumber(selectedCharCount)} 字 · ${rangeBounds ? "占所选范围" : "占全文"} ${Math.round(percent)}%`
    : `${visibleChapters.length > 0 ? `${visibleChapters.length} 章 · ` : ""}约 ${formatNumber(rangeCharCount || sourceCharCount)} 字`;
  const charModeHint = hasVisibleRange && selectedStartChapter && selectedEndChapter
    ? `按章节边界覆盖第 ${selectedStartChapter.chapterIndex + 1} 章 ~ 第 ${selectedEndChapter.chapterIndex + 1} 章`
    : "输入字数后会自动换算为章节范围";

  return (
    <div className="space-y-2 rounded-md border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">{uiI18n.t("sourceRange", {ns: "bookAnalysis"})}</div>
        <div className="inline-flex rounded-md bg-muted/40 p-1">
          {([
            ["full", fullRangeLabel],
            ["chapter", "按章节"],
            ["chars", "按字数"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={cn(
                "h-7 rounded px-3 text-xs transition-colors",
                mode === key ? "bg-background text-foreground" : "text-muted-foreground hover:text-foreground",
                key !== "full" && !sourceSelected ? "cursor-not-allowed opacity-50" : "",
              )}
              disabled={key !== "full" && !sourceSelected}
              onClick={() => selectMode(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {mode === "chapter" ? (
        <div className="grid gap-2 lg:grid-cols-[1fr_1fr]">
          {canUseChapterRange ? (
            <>
              <SelectControl
                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                value={selectedRange?.startChapterIndex ?? visibleChapters[0]?.chapterIndex ?? 0}
                onChange={(event) => {
                  const startChapterIndex = Number(event.target.value);
                  const fallbackEnd =
                    selectedRange?.endChapterIndex ?? visibleChapters[visibleChapters.length - 1]?.chapterIndex ?? startChapterIndex;
                  applyChapterRange(startChapterIndex, Math.max(startChapterIndex, fallbackEnd));
                }}
              >
                {visibleChapters.map((chapter) => (
                  <option key={chapter.id} value={chapter.chapterIndex}>
                    起：第 {chapter.chapterIndex + 1} 章 · {shortTitle(chapter.title)}
                  </option>
                ))}
              </SelectControl>
              <SelectControl
                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                value={selectedRange?.endChapterIndex ?? visibleChapters[visibleChapters.length - 1]?.chapterIndex ?? 0}
                onChange={(event) => {
                  const endChapterIndex = Number(event.target.value);
                  const fallbackStart = selectedRange?.startChapterIndex ?? visibleChapters[0]?.chapterIndex ?? endChapterIndex;
                  applyChapterRange(fallbackStart, endChapterIndex);
                }}
              >
                {visibleChapters
                  .filter((chapter) => chapter.chapterIndex >= (selectedRange?.startChapterIndex ?? visibleChapters[0]?.chapterIndex ?? 0))
                  .map((chapter) => (
                    <option key={chapter.id} value={chapter.chapterIndex}><UiText namespace="bookAnalysis" messageKey="endChapterValue" values={{value1: (chapter.chapterIndex + 1), value2: (shortTitle(chapter.title))}} /></option>
                  ))}
              </SelectControl>
            </>
          ) : (
            <RangeLoadHint
              requested={chaptersRequested}
              loading={chaptersLoading}
              error={chaptersError}
              sourceSelected={sourceSelected}
            />
          )}
        </div>
      ) : null}

      {mode === "chars" ? (
        <div className="space-y-2">
          <div className="grid gap-2 lg:grid-cols-[1fr_1fr]">
            <Input
              className="h-9 text-xs"
              value={charStartInput}
              disabled={!canUseChapterRange}
              onChange={(event) => setCharStartInput(event.target.value)}
              onBlur={() => applyCharRange(charStartInput, charEndInput)}
              placeholder={uiI18n.t("startCharCountPlaceholder", {ns: "bookAnalysis"})}
            />
            <Input
              className="h-9 text-xs"
              value={charEndInput}
              disabled={!canUseChapterRange}
              onChange={(event) => setCharEndInput(event.target.value)}
              onBlur={() => applyCharRange(charStartInput, charEndInput)}
              placeholder={uiI18n.t("endCharCountPlaceholder", {ns: "bookAnalysis"})}
            />
          </div>
          <div className="text-xs text-muted-foreground">{charModeHint}</div>
          {!canUseChapterRange ? (
            <RangeLoadHint
              requested={chaptersRequested}
              loading={chaptersLoading}
              error={chaptersError}
              sourceSelected={sourceSelected}
            />
          ) : null}
        </div>
      ) : null}

      {mode === "chapter" && canUseChapterRange ? (
        <div className="flex flex-wrap gap-1.5">
          {buildRecommendedSourceRangeForGoal(sortedChapters, "adaptation") ? (
            <QuickButton
              onClick={() => {
                const recommended = buildRecommendedSourceRangeForGoal(sortedChapters, "adaptation");
                if (recommended) {
                  applyChapterRange(recommended.startChapterIndex, recommended.endChapterIndex);
                }
              }}
            >
              {uiI18n.t("recommendedOpeningRange", { ns: "bookAnalysis" })}
            </QuickButton>
          ) : null}
          {buildRecommendedSourceRangeForGoal(sortedChapters, "continuation") ? (
            <QuickButton
              onClick={() => {
                const recommended = buildRecommendedSourceRangeForGoal(sortedChapters, "continuation");
                if (recommended) {
                  applyChapterRange(recommended.startChapterIndex, recommended.endChapterIndex);
                }
              }}
            >
              {uiI18n.t("recommendedEndingRange", { ns: "bookAnalysis" })}
            </QuickButton>
          ) : null}
          <QuickButton onClick={() => applyChapterPreset("first5")}>{uiI18n.t("firstFiveChapters", {ns: "bookAnalysis"})}</QuickButton>
          <QuickButton onClick={() => applyChapterPreset("last5")}>{uiI18n.t("lastFiveChapters", {ns: "bookAnalysis"})}</QuickButton>
          <QuickButton onClick={() => applyChapterPreset("frontThird")}>{uiI18n.t("firstThird", {ns: "bookAnalysis"})}</QuickButton>
          <QuickButton onClick={() => applyChapterPreset("middleThird")}>{uiI18n.t("middleThird", {ns: "bookAnalysis"})}</QuickButton>
          <QuickButton onClick={() => applyChapterPreset("backThird")}>{uiI18n.t("lastThird", {ns: "bookAnalysis"})}</QuickButton>
        </div>
      ) : null}

      {mode === "chars" && canUseChapterRange ? (
        <div className="flex flex-wrap gap-1.5">
          {CHAR_PRESETS.map((preset) => (
            <QuickButton key={preset} onClick={() => applyCharPreset(preset)}>
              {uiI18n.t("display.charPreset", {ns: "bookAnalysis", value: formatNumber(preset)})}
            </QuickButton>
          ))}
        </div>
      ) : null}

      <div className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-foreground">{rangeTitle}</span>
          <span className="font-mono tabular-nums text-muted-foreground">{rangeDetail}</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-success"
            style={{
              marginLeft: `${hasVisibleRange ? barLeft : 0}%`,
              width: `${hasVisibleRange ? barWidth : 100}%`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

function QuickButton({ children, onClick }: { children: string; onClick: () => void }) {
  useUiTranslation("bookAnalysis");
  return (
    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={onClick}>
      {children}
    </Button>
  );
}

function RangeLoadHint({
  requested,
  loading,
  error,
  sourceSelected,
}: {
  requested: boolean;
  loading: boolean;
  error?: string;
  sourceSelected: boolean;
}) {
  let message = "选择文档后可按章节或字数限制本次读取范围。";
  if (sourceSelected && loading) {
    message = uiI18n.t("display.rangeLoading", {ns: "bookAnalysis"});
  } else if (sourceSelected && error) {
    message = "章节范围加载失败，可先按全文继续。";
  } else if (sourceSelected && requested) {
    message = "当前文档章节不足，可按全文继续。";
  } else if (sourceSelected) {
    message = uiI18n.t("display.rangeModeHint", {ns: "bookAnalysis"});
  }
  return (
    <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground">
      {message}
    </div>
  );
}
