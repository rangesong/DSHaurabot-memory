# 主人私聊的输入绑定资料通道

Thinkstar 为主人私聊准备的检索资料和表达策略通过原生上下文注册表提供。真实主人的 `user` 正文保持原样；资料没有改名、删品牌或改成另一种人物台词。

## 接口和部署顺序

先安装原生 `--repair-owner-runtime-context` 补丁，再更新 Thinkstar 模块。原生 `pushToSession` 在异步 prompt hooks 前确定真实输入 ID，并提供：

```js
info.inputContext = {
  protocol: 'aurabot-input-context/v1',
  inputId,
  contribute({ packetId, text, isCurrent }) { /* 同步返回 boolean */ }
}
```

`packetId` 使用本次 recall 的 ID，`text` 是完整准备资料。`isCurrent` 是同步、只读的生产者有效性检查；模块关闭、模式/人格变化、原资料被撤回时不再提供该资料。它不重新召回、不调用模型，也不改数据库。

原生层只在 SDK 实际 claim 对应输入时激活该输入的贡献，以命名 section `aurabot-input-context:<inputId>:<packetId>` 进入 SDK 标准 runtime snapshot。模块不手工追加或伪造 `runtime-context` 消息，不依赖“当前会话最后一份资料”缓存。排队输入、steer 和工具后续步骤必须由原生层维持自己的实际输入绑定。

主人收件的可信本地主动唤起可以保持其真实的 `guest` 来源；原生层验证实际 sender 列表为空后，为这一条输入提供同一通道。模块按实际 input ID 和 section 验证，不根据正文冒充主人。外部联系人、混合 sender 和群不因此取得主人通道。

范围还保留宿主原有的主人主动搭话、轻追问和审批提示：这些内部调用发往配置中的主人私聊，真实 speakers 为空。它们可以取得接收目标绑定的资料，但 `source.speaker.role` 仍为原来的 `guest`，不会升级为主人发言。commit 和实际 claim 必须同时符合原始 input ID、完整正文、该 `guest` 来源角色和当前主人／人格权限；其它联系人、群聊、有明确外来或混合 speaker 的输入不能借用此范围。该规则从原生调用事实推导，不接受调用者自报的 trusted 选项。

原生通道缺失、已封口、拒绝或抛错时，真实主人私聊不会回退为在 `user` 正文里拼接资料。原始正文、数据库、常驻人物/关系记忆保持可用；该次动态资料记录为 held，不生成注入成功回执，也不自动重试模型。

## 可观察状态

模块状态中的 `owner_input_context` 包含 `contributed`、`missing`、`rejected` 准备次数，以及最后一次准备状态。它们是本模块实例的准备计数，不是模型采用量或 QQ 发送结果。

recall 的 `input_context` 记录协议、input/packet ID、section name 和资料哈希。缺失/拒绝通道使用 `held_missing_input_context_channel` 或 `held_rejected_input_context_channel`。

只有在最终 `llm/stream` 请求里同时观察到以下信息，HostContextMonitor 才记录注入回执：

- 最新真实 Aurabot 输入的 message ID 与准备绑定一致；
- 最新标准 runtime snapshot 的命名 section、完整文本和文本哈希一致；
- snapshot 的实际正文包含 SDK 按标准规则转义后的完整资料；
- 准备记录及其来源仍有效，没有被修改或撤回。

回执中的 `input_context` 记录精确绑定和 snapshot message ID。即使已观察注入，`actual_use` / `model_actual_use` 仍为 `unknown`；这不证明模型采纳资料或已经发到 QQ。

## 保留的范围

群和其他联系人保持既有路径。明确由内部 `bindIsolated` 登记的随机 `thinkstar-panel-evaluation:<UUID>` 临时会话保留原隔离评估路径；它不能覆盖真实宿主 Agent，调用者传入的 `isolated` 布尔值不构成豁免。

SDK 的 context 行默认折叠，用户仍可展开查看。这是来源和展示边界，不是保密或品牌隐藏功能。内容应继续忠实描述资料来源。

针对性验证使用 `node scripts/run-tests.js aurabot-context-monitor.test.js aurabot-module.test.js owner-output-guard.test.js`；原生 helper 的实际 SDK 验证单独运行。测试仅使用受管合成 scratch，不调用在线模型或 QQ。
