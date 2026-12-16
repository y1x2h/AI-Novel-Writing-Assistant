import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  narrativeForecastModelOutputSchema,
  type NarrativeForecastModelOutput,
} from "@ai-novel/shared/types/narrativeForecast";
import type { PromptAsset } from "../../core/promptTypes";
import { NOVEL_PROMPT_BUDGETS } from "./promptBudgetProfiles";

export interface NarrativeForecastPromptInput {
  novelTitle: string;
  genreLabel: string | null;
  bookPositioning: string | null;
  divergence: string;
  baseChapter: number;
  horizon: number;
  branchCount: number;
  storyTimeLabel: string | null;
  characterDigest: string;
  recentChapterDigest: string;
  openHookDigest: string;
}

const forecastSystem = [
  "你是长篇小说策划，负责为作者推演「如果从这里分岔，后面可能怎么走」。",
  "你产出的所有分支都只是供作者比较方向的计划材料，永远不算正史：不能写成既定事实，也不能要求后续章节照着执行。",
  "必须保留已有正史：已写章节发生过的事件、人物硬事实、世界规则和既定主线都不能被改写或抹掉。",
  "如果某个设想会和正史、人物设定或世界规则冲突，就把冲突写进这条分支的 risks，而不是把冲突内容当成正常推进。",
  "每条分支是一个彼此隔离的平行世界：分支之间不共享对方发生的事件、角色决定、世界变化或线索回收，不能把别条分支的前提当成自己的前提。",
  "必须恰好输出请求数量的分支；顺序不代表优先级或推荐，不要给分支打分、排名或宣称哪条更好。",
  "每条分支的 beats 从基准章节的下一章开始，连续覆盖推演跨度的每一章，chapter 填写真实章节号，一章一条。",
  "characterDecisions 只记录该分支中关键角色主动做出的选择；projectedChanges 写这批章节结束后角色、关系、世界和线索的可观察变化，没有变化就留空数组。",
  "uncertainties 写这条分支里最不确定、最需要作者拍板的点；intentRationale 说明这条分支为什么成立，以及它体现的分歧方向。",
  "语气保持具体可写：写清楚谁做了什么、代价是什么、局面怎么变化，不要写空泛的主题词。",
  "只使用输入中给出的作品信息，不补写输入里没有的人物、地点或设定。",
].join("\n");

export const narrativeForecastPrompt: PromptAsset<
  NarrativeForecastPromptInput,
  NarrativeForecastModelOutput
> = {
  id: "novel.narrative.forecast",
  version: "v1",
  taskType: "outline_planning",
  mode: "structured",
  language: "zh",
  contextPolicy: { maxTokensBudget: NOVEL_PROMPT_BUDGETS.narrativeForecast },
  repairPolicy: { maxAttempts: 1 },
  semanticRetryPolicy: { maxAttempts: 1 },
  outputSchema: narrativeForecastModelOutputSchema,
  structuredOutputHint: {
    compact: true,
    note: "beats 的 chapter 必须是真实整数章节号，从基准章节的下一章开始逐章覆盖；不要输出 branchId，服务端会按顺序分配。",
  },
  management: { productPrompt: true, editModes: ["readonly"] },
  render: (input) => [
    new SystemMessage(forecastSystem),
    new HumanMessage([
      `作品：《${input.novelTitle}》`,
      `题材定位：${[input.genreLabel, input.bookPositioning].filter(Boolean).join("｜") || "未填写"}`,
      `基准：已经写到第 ${input.baseChapter} 章；从第 ${input.baseChapter + 1} 章开始推演 ${input.horizon} 章`,
      `当前故事时间：${input.storyTimeLabel || "未标注"}`,
      `分支数量：${input.branchCount}`,
      "",
      "作者想检验的分歧：",
      input.divergence,
      "",
      "主要角色：",
      input.characterDigest || "无",
      "",
      "近期章节：",
      input.recentChapterDigest || "无",
      "",
      "尚未回收的线索：",
      input.openHookDigest || "无",
      "",
      `请输出 ${input.branchCount} 条互相隔离的分支，每条覆盖第 ${input.baseChapter + 1} 到第 ${input.baseChapter + input.horizon} 章。`,
    ].join("\n")),
  ],
  postValidate: (output, input) => {
    if (output.branches.length !== input.branchCount) {
      throw new Error(`需要 ${input.branchCount} 条分支，当前返回 ${output.branches.length} 条。`);
    }
    const start = input.baseChapter + 1;
    const end = input.baseChapter + input.horizon;
    for (const [index, branch] of output.branches.entries()) {
      if (!branch.beats.length) {
        throw new Error(`第 ${index + 1} 条分支没有章节节拍。`);
      }
      if (!branch.beats.some((beat) => beat.chapter >= start && beat.chapter <= end)) {
        throw new Error(`第 ${index + 1} 条分支的节拍全部落在第 ${start} 到第 ${end} 章之外。`);
      }
    }
    return output;
  },
};
