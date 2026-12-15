# 伏笔账本读取与同步

getPayoffLedger 的普通调用保留原有 syncIfMissing 行为。正式正文准备属于读取范围：`withPayoffLedgerReadScope` 在当前异步调用链内禁止空账本触发 syncLedger，等价于已有 syncIfMissing:false 参数。

这个范围不把空账本伪造为已同步，不修改冻结的上下文组装器，也不影响并发旧调用。实际抽取和账本提交由 production 的 reconcile 检查点与事务消费者负责。读取失败继续传播，不能把失败当作空账本成功。

验证见 `tests/payoffLedgerReadScope.test.js` 和开启 RAG、空账本的原生入口临时库联测。

## 撤回规划与推进判定

`superseded` 表示作者明确撤回了这条伏笔所依赖的规划，例如 Book Contract 阶段回报被替换或移除。它与 `failed`（正文执行失败、线索作废）是两件事：撤回的规划退出执行义务，但保留原账本项、原摘要与历史。

- 只有明确撤回依据可以触发：Book Contract 来源退役由 `resolveSupersededBookContractLedgerKeys` 确定性识别；其余情况必须由 AI 在 `statusReason` 写明撤回了哪条规划。
- 本章没有提到、本轮对账没有命中、或者写起来困难，都不构成撤回依据；已 `paid_off` 的历史永远不改为 `superseded`。
- `superseded` 不进入待兑现、紧急、逾期分类，也不生成 `payoff_overdue` / `payoff_missing_progress` 提醒；章节上下文、规划上下文与改书查证都会跳过它。
- 同名复用不会命中 `superseded`，新伏笔不会继承已撤回的账本项。

`progressKind` 区分提及与推进。只有新增证据、改变风险或范围、改变关系、或改变读者/角色能得出的结论才算推进；只是复述、回忆同一事实记为提及。`applyPayoffMentionGuard` 在写入前强制：提及不得前移 `lastTouchedChapterOrder`，也不得改变状态，作者撤回与执行失败两种显式判断除外。这条守卫生效于对账写入、章节资产增量写入与整本对账消费三条路径。
