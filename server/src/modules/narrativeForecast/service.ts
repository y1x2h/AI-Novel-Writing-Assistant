import type {
  GenerateNarrativeForecastRequest,
  NarrativeForecast,
} from "@ai-novel/shared/types/narrativeForecast";
import { AppError } from "../../middleware/errorHandler";
import { runStructuredPrompt } from "../../prompting/core/promptRunner";
import { narrativeForecastPrompt } from "../../prompting/prompts/novel/narrativeForecast.prompts";
import {
  assertForecastRequestShape,
  assignForecastBranchIds,
  computeForecastContextFingerprint,
} from "./domain/forecastPlan";
import {
  narrativeForecastRepository,
  type ForecastNovelContext,
  type NarrativeForecastRepository,
} from "./repository";

function clip(value: string | null | undefined, limit: number): string {
  return (value ?? "").trim().slice(0, limit);
}

function buildCharacterDigest(characters: ForecastNovelContext["characters"]): string {
  return characters
    .map((character) => {
      const facts = [
        clip(character.personality, 80) ? `性格：${clip(character.personality, 80)}` : "",
        clip(character.currentState, 100) ? `当前状态：${clip(character.currentState, 100)}` : "",
        clip(character.currentGoal, 100) ? `当前目标：${clip(character.currentGoal, 100)}` : "",
      ].filter(Boolean);
      return `- ${character.name}（${character.role}）${facts.length ? `｜${facts.join("｜")}` : ""}`;
    })
    .join("\n");
}

function buildRecentChapterDigest(chapters: ForecastNovelContext["recentChapters"]): string {
  return chapters
    .map((chapter) => `第 ${chapter.order} 章《${chapter.title}》：${clip(chapter.summary, 300) || "暂无摘要"}`)
    .join("\n");
}

function buildOpenHookDigest(hooks: ForecastNovelContext["openHooks"]): string {
  return hooks
    .map((hook) => `- ${hook.title}（${hook.status}｜${hook.priority}）：${clip(hook.description, 160)}`)
    .join("\n");
}

function buildPositioningLabel(context: ForecastNovelContext): string {
  return [
    context.novel.bookSellingPoint,
    context.novel.styleTone,
    context.novel.description,
  ]
    .map((item) => clip(item, 160))
    .filter(Boolean)
    .join("｜");
}

/**
 * 非正史走向推演：一次生成多条互相隔离的后续走向，只供作者比较，不改动任何正史数据。
 * 服务端只负责窗口边界、分支编号和上下文指纹，走向内容全部来自 AI。
 */
export class NarrativeForecastService {
  constructor(private readonly repo: NarrativeForecastRepository = narrativeForecastRepository) {}

  async list(input: { novelId: string; limit?: number }): Promise<NarrativeForecast[]> {
    return this.repo.listByNovel(input);
  }

  async remove(id: string): Promise<void> {
    const existing = await this.repo.findById(id);
    if (!existing) {
      throw new AppError("找不到这份走向推演。", 404);
    }
    await this.repo.delete(id);
  }

  async generate(input: GenerateNarrativeForecastRequest): Promise<NarrativeForecast> {
    assertForecastRequestShape(input);
    const context = await this.repo.findNovelContext({
      novelId: input.novelId,
      baseChapter: input.baseChapter,
    });
    if (!context) {
      throw new AppError("小说不存在。", 404);
    }
    if (input.baseChapter > 0 && context.recentChapters.length === 0) {
      throw new AppError("找不到作为推演基准的章节。", 400);
    }

    const characterDigest = buildCharacterDigest(context.characters);
    const recentChapterDigest = buildRecentChapterDigest(context.recentChapters);
    const openHookDigest = buildOpenHookDigest(context.openHooks);
    const contextText = [
      context.novel.title,
      context.novel.genreLabel ?? "",
      buildPositioningLabel(context),
      context.storyTimeLabel ?? "",
      characterDigest,
      recentChapterDigest,
      openHookDigest,
    ].join("\n");
    const contextFingerprint = computeForecastContextFingerprint({
      novelId: input.novelId,
      divergence: input.divergence,
      branchCount: input.branchCount,
      horizon: input.horizon,
      baseChapter: input.baseChapter,
      contextText,
    });

    const result = await runStructuredPrompt({
      asset: narrativeForecastPrompt,
      promptInput: {
        novelTitle: context.novel.title,
        genreLabel: context.novel.genreLabel,
        bookPositioning: buildPositioningLabel(context),
        divergence: input.divergence.trim(),
        baseChapter: input.baseChapter,
        horizon: input.horizon,
        branchCount: input.branchCount,
        storyTimeLabel: context.storyTimeLabel,
        characterDigest,
        recentChapterDigest,
        openHookDigest,
      },
      options: {
        provider: input.provider,
        model: input.model,
        temperature: input.temperature ?? 0.8,
        novelId: input.novelId,
        entrypoint: "narrative_forecast",
      },
    });

    const branches = assignForecastBranchIds(result.output.branches, {
      baseChapter: input.baseChapter,
      horizon: input.horizon,
    });
    if (branches.length !== input.branchCount) {
      throw new Error(`走向推演应返回 ${input.branchCount} 条分支，实际返回 ${branches.length} 条。`);
    }
    for (const branch of branches) {
      if (!branch.beats.length) {
        throw new Error(`分支 ${branch.branchId} 没有落在推演窗口内的章节节拍。`);
      }
    }

    await this.repo.markStale({ novelId: input.novelId });
    return this.repo.create({
      novelId: input.novelId,
      divergence: input.divergence.trim(),
      horizon: input.horizon,
      baseChapter: input.baseChapter,
      branchCount: branches.length,
      contextFingerprint,
      branches,
      provider: result.meta.provider ?? input.provider ?? null,
      model: result.meta.model ?? input.model ?? null,
    });
  }
}

export const narrativeForecastService = new NarrativeForecastService();
