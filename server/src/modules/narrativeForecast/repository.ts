import { z } from "zod";
import type { Prisma } from "@prisma/client";
import {
  narrativeForecastBranchSchema,
  type NarrativeForecast,
  type NarrativeForecastStatus,
} from "@ai-novel/shared/types/narrativeForecast";
import { prisma } from "../../db/prisma";

const branchesSchema = z.array(narrativeForecastBranchSchema);

function parseBranches(value: string | null | undefined): NarrativeForecast["branches"] {
  if (!value) {
    return [];
  }
  try {
    const parsed = branchesSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

type ForecastRow = Awaited<ReturnType<typeof prisma.narrativeForecast.findFirst>>;

export function mapNarrativeForecast(row: NonNullable<ForecastRow>): NarrativeForecast {
  return {
    id: row.id,
    novelId: row.novelId,
    divergence: row.divergence,
    horizon: row.horizon,
    baseChapter: row.baseChapter,
    branchCount: row.branchCount,
    contextFingerprint: row.contextFingerprint,
    status: row.status as NarrativeForecastStatus,
    branches: parseBranches(row.branchesJson),
    provider: row.provider,
    model: row.model,
    createdAt: toIso(row.createdAt),
  };
}

export interface CreateNarrativeForecastInput {
  novelId: string;
  divergence: string;
  horizon: number;
  baseChapter: number;
  branchCount: number;
  contextFingerprint: string;
  branches: NarrativeForecast["branches"];
  provider: string | null;
  model: string | null;
}

export interface NarrativeForecastRepository {
  listByNovel(input: { novelId: string; limit?: number }): Promise<NarrativeForecast[]>;
  findById(id: string): Promise<NarrativeForecast | null>;
  create(input: CreateNarrativeForecastInput): Promise<NarrativeForecast>;
  markStale(input: { novelId: string; exceptId?: string }): Promise<void>;
  delete(id: string): Promise<void>;
  findNovelContext(input: { novelId: string; baseChapter: number }): Promise<ForecastNovelContext | null>;
}

export interface ForecastNovelContext {
  novel: {
    id: string;
    title: string;
    description: string | null;
    genreLabel: string | null;
    bookSellingPoint: string | null;
    styleTone: string | null;
    estimatedChapterCount: number | null;
  };
  characters: Array<{
    name: string;
    role: string;
    personality: string | null;
    currentState: string | null;
    currentGoal: string | null;
  }>;
  recentChapters: Array<{ order: number; title: string; summary: string }>;
  openHooks: Array<{ title: string; description: string; status: string; priority: string }>;
  storyTimeLabel: string | null;
}

export class PrismaNarrativeForecastRepository implements NarrativeForecastRepository {
  constructor(private readonly db: Prisma.TransactionClient = prisma) {}

  async listByNovel(input: { novelId: string; limit?: number }): Promise<NarrativeForecast[]> {
    const rows = await this.db.narrativeForecast.findMany({
      where: { novelId: input.novelId },
      orderBy: [{ createdAt: "desc" }],
      take: input.limit ?? 20,
    });
    return rows.map(mapNarrativeForecast);
  }

  async findById(id: string): Promise<NarrativeForecast | null> {
    const row = await this.db.narrativeForecast.findUnique({ where: { id } });
    return row ? mapNarrativeForecast(row) : null;
  }

  async create(input: CreateNarrativeForecastInput): Promise<NarrativeForecast> {
    const row = await this.db.narrativeForecast.create({
      data: {
        novelId: input.novelId,
        divergence: input.divergence,
        horizon: input.horizon,
        baseChapter: input.baseChapter,
        branchCount: input.branchCount,
        contextFingerprint: input.contextFingerprint,
        status: "active",
        branchesJson: JSON.stringify(input.branches),
        provider: input.provider,
        model: input.model,
      },
    });
    return mapNarrativeForecast(row);
  }

  async markStale(input: { novelId: string; exceptId?: string }): Promise<void> {
    await this.db.narrativeForecast.updateMany({
      where: {
        novelId: input.novelId,
        status: "active",
        ...(input.exceptId ? { id: { not: input.exceptId } } : {}),
      },
      data: { status: "stale" },
    });
  }

  async delete(id: string): Promise<void> {
    await this.db.narrativeForecast.delete({ where: { id } });
  }

  async findNovelContext(input: { novelId: string; baseChapter: number }): Promise<ForecastNovelContext | null> {
    const novel = await this.db.novel.findUnique({
      where: { id: input.novelId },
      select: {
        id: true,
        title: true,
        description: true,
        bookSellingPoint: true,
        styleTone: true,
        estimatedChapterCount: true,
        genre: { select: { name: true } },
      },
    });
    if (!novel) {
      return null;
    }
    const [characters, recentChapters, openHooks, storyAnchor] = await Promise.all([
      this.db.character.findMany({
        where: { novelId: input.novelId },
        orderBy: [{ role: "asc" }, { name: "asc" }],
        take: 8,
        select: { name: true, role: true, personality: true, currentState: true, currentGoal: true },
      }),
      this.db.chapter.findMany({
        where: { novelId: input.novelId, order: { lte: input.baseChapter } },
        orderBy: { order: "desc" },
        take: 6,
        select: {
          order: true,
          title: true,
          content: true,
          chapterSummary: { select: { summary: true } },
        },
      }),
      this.db.timelineHook.findMany({
        where: { novelId: input.novelId, status: { in: ["open", "addressed"] } },
        orderBy: [{ createdInChapterIndex: "asc" }, { updatedAt: "desc" }],
        take: 8,
        select: { title: true, description: true, status: true, priority: true },
      }),
      this.db.chapterTimeAnchor.findFirst({
        where: { novelId: input.novelId, chapterIndex: { lte: input.baseChapter } },
        orderBy: { chapterIndex: "desc" },
        select: { timeLabel: true },
      }),
    ]);
    return {
      novel: {
        id: novel.id,
        title: novel.title,
        description: novel.description,
        genreLabel: novel.genre?.name ?? null,
        bookSellingPoint: novel.bookSellingPoint,
        styleTone: novel.styleTone,
        estimatedChapterCount: novel.estimatedChapterCount,
      },
      characters,
      recentChapters: recentChapters
        .slice()
        .reverse()
        .map((chapter) => ({
          order: chapter.order,
          title: chapter.title,
          summary: (chapter.chapterSummary?.summary || chapter.content || "").trim().slice(0, 400),
        })),
      openHooks,
      storyTimeLabel: storyAnchor?.timeLabel ?? null,
    };
  }
}

export const narrativeForecastRepository = new PrismaNarrativeForecastRepository();
