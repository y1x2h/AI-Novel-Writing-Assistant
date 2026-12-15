# 审稿问题分级与双证据约束

## Background

章节审校过去只按 `severity` 区分轻重，问题正文里常见两类混淆：一是把作者口味差异说成必须修改，二是给出「节奏偏弱」这类无法定位的空泛结论。修复链随后按 `severity` 直接驱动正文改写，容易为了口味偏好改写本来有效的段落。

## Decision

审校输出新增两个结构化字段，由 AI 判断、代码校验：

- `disposition`：`blocking`（必须改）、`advisory`（建议改）、`observation`（仅提示）。
- `ruleBasis` + `quote`：双证据。`quote` 是正文里逐字存在的 8–60 字原文摘录，`ruleBasis` 是这条判断依据的规则来源。

`ruleBasis` 限定为 `chapter_mission`、`structure_obligation`、`world_rule`、`reader_experience`、`prose_quality`、`continuity`、`author_taste`。客观矛盾与口味偏好必须分开：`author_taste` 只能出现在 `advisory` 或 `observation` 上。

## Current Rule

- `blocking` 只用于客观矛盾、硬性义务缺口或无法发布的缺陷；其它情况一律 `advisory` / `observation`。
- `blocking` 与 `advisory` 必须同时给出 `quote` 与 `ruleBasis`；`blocking` 缺任一项由 `postValidate` 拒绝并进入语义重试。
- 只要给出 `quote`，就必须能在当前正文中找到。比较时忽略空白与常见标点，但不做同义改写，防止模型凭空造句。
- `blocking` 搭配 `author_taste` 属于分类错误，同样由 `postValidate` 拒绝。
- 缺失 `disposition` 的历史输出不补造语义：排序与展示按 `severity` 回退（`critical`/`high` → blocking，`medium` → advisory，`low` → observation），校验只针对 AI 显式声明的 `blocking`。
- 轻审校不承担阻塞判定：`audit.chapter.light` 的 issues 只能是 `advisory` / `observation`，是否阻塞只由 `continueRecommendation` 决定。
- 修复链先处理 `blocking`，再处理 `advisory`，`observation` 排最后；修文提示词明确 `observation` 不作为扩写或改剧情的理由。
- 失败模式保持语义重试，不降级为「报告不可用」：`postValidate` 抛错即要求模型重新给出可核对的证据，而不是静默删除问题。

## Compatibility

两个字段都是可选的，历史质量报告、审计问题与前端旧数据无需迁移。新增字段随 `QualityReport.issues` JSON 一并保存，客户端只在存在时展示「必须改 / 建议改」标记。

## Failure Modes

- **模型反复被判引用不存在**：先确认摘录是否真的逐字来自正文，再核对比较前是否只做了空白与标点归一化；不要放宽到同义匹配。
- **所有问题都被标成 blocking**：检查提示词中「客观矛盾与口味偏好分开」的约束，以及 `ruleBasis` 是否集中在 `author_taste`。
- **修复后问题仍在**：确认修复输入里的 `disposition` 是否正确透传，以及 `observation` 是否被误当作必须修改。

## Related Modules

- `server/src/services/audit/reviewIssueEvidence.ts`
- `server/src/services/audit/auditSchemas.ts`
- `server/src/prompting/prompts/audit/audit.prompts.ts`
- `server/src/prompting/prompts/novel/review.prompts.ts`
- `server/src/services/novel/runtime/repair/chapterRepairRuntime.ts`
- `shared/types/novel.ts`
