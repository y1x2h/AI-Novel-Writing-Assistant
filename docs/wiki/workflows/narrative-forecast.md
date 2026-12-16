# 非正史走向推演

## 背景

作者在写某一章时经常需要先比较几种后续方向，但现有章节生产链只接受一条确定规划：一旦落成大纲或章节任务，就会进入正史，后续正文、时间线和伏笔台账都会按它推进。缺少一条“只比较、不生效”的通道时，作者只能用对话反复试写，试写内容又会污染上下文。

走向推演把这类探索收敛成独立数据：从当前章节出发，一次生成多条互相隔离的后续分支，供作者比较后自行决定下一步写哪条（或都不写）。

## 决策

- 推演属于计划材料，永远不成正史。它只写入 `NarrativeForecast`，不写章节、大纲、时间线事件、伏笔台账或任何运行快照，也不会被章节生产链读取。
- 分支之间严格隔离。每个分支是独立的平行世界，不能把别条分支发生的事件、角色决定和世界变化当成自己的前提。
- 正史冲突只能进 `risks`。与已写章节、人物硬事实、世界规则冲突的设想不作为分支内容推进，而是作为风险提示作者。
- AI 负责全部语义判断：分歧如何展开、角色会怎么选、哪些变化会投射到角色/关系/世界/线索、有哪些风险与不确定点。服务端只做窗口边界、分支编号、上下文指纹和数量校验。
- 上下文变化时旧推演标为 `stale`。同一本书重新生成推演后，旧的 active 推演统一转为 `stale`，界面提示“结论可能不再成立”，但不删除历史，作者可自行删除。

## 当前规则

- 分支数量 2–4，推演跨度 3–8 章；基准章节取当前选中章节的章节号，节拍章节号会被夹到 `[基准章 + 1, 基准章 + 跨度]` 并按章去重、排序。
- `branchId` 由服务端按模型返回顺序分配为 `branch-1..N`，不信任模型自报编号；模型返回的分支数量必须恰好等于请求数量，否则整次生成失败（不静默裁剪或补足）。
- `contextFingerprint` 是 `novelId + 分歧 + 分支数量 + 跨度 + 基准章 + 组装后的上下文文本` 的稳定哈希，用于判断一份推演是否还成立；它不参与创作判断。
- 提示词固定为 `novel.narrative.forecast@v1`（`outline_planning` / structured），必须在 `prompting/prompts/novel/narrativeForecast.prompts.ts` 定义并通过注册表加载；禁止在服务内拼接提示词。
- 推演结果只通过 `/api/narrative-forecast` 读写，界面入口固定在章节写作页右栏“走向推演”页签；不新增自动应用、自动写章节或自动改大纲的动作。

## 示例

- 推荐：作者想比较“提前摊牌”和“隐忍收线”，写清分歧后生成 3 条分支，比较节拍与风险，再回到章节任务表按自己的选择动手。
- 禁止：把某条分支的节拍直接复制成章节任务或正文，或让推演结果触发时间线、伏笔、资源同步。
- 禁止：在服务里按关键词改写模型给的分支内容或风险，用规则替 AI 做语义判断。

## 失败模式

- 模型返回条数不足或超出窗口：生成失败并提示，界面保留上一次成功推演；不要用占位分支补齐。
- 推演看起来与最新正文矛盾：检查该条推演状态是否为 `stale`，以及生成时的基准章与跨度；重新生成即可，不要手工修改 `branchesJson`。
- 分支内容互相引用对方事件：属于提示词约束失效，应从 Prompt 的隔离要求排查，而不是在服务端删除冲突句。

## 相关模块

- `shared/types/narrativeForecast.ts`
- `server/src/modules/narrativeForecast/`
- `server/src/prompting/prompts/novel/narrativeForecast.prompts.ts`
- `server/src/routes/narrativeForecast.ts`
- `client/src/pages/novels/components/chapterExecution/components/ForecastPanel.tsx`
- `client/src/api/narrativeForecast.ts`

## 来源文档

- Prompt 注册规范：`../../server/src/prompting/README.md`
- 结构化 AI 决策边界：[structured-decision-authority.md](../prompts/structured-decision-authority.md)
- 章节生产链路：[chapter-production-chain.md](./chapter-production-chain.md)
