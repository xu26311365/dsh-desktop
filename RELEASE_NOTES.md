# DSH Desktop · Windows x64 · 社区个人版 0.2.3-alpha.3.1

- 上游基线: deepseek-ai/deepseek-harness `841f76d3`（构建版本 0.2.3-alpha.3；构建 SHA、安装器与日志见页首 Build 段）
- 本版本 0.2.3-alpha.3.1 = 上游 alpha.3 之上的社区累计改动，重点修复了 **LLM 密钥轮换（fallback-key 池）状态展示** 的缺陷链，并修复主密钥状态圆点不显示的问题。

## 本版新增（自 0.2.3-alpha.3 起）

- **密钥轮换状态展示修复链**（packages/llm/llm-pi-ai + packages/client/ui-settings-models）:
  - 缺陷链 D1–D7: 首请求 429 走 thrown 路径误 settle 冷却（D1）、401 AUTH 不 walk 兄弟 key（D2）、quota 耗尽 key 不冷却导致池钉死（D3/D4）、endpoint 故障无熔断（F1/F2-B）、D6/D7 冷却/排除读侧一致性。
  - **主密钥状态圆点不显示修复**（commit dae50cca）: `ensureKeyStateProviders` 原只在插件 mount 时调一次；provider 行变化时 registry publish 回调与 `loader/volatile-update` 监听器漏调 → 首次 mount 时 `fallbackApiKeys` 为空的 provider 永不注册 key-state reader，之后存了 key 也读不到状态。现两处补调，圆点恢复显示。
  - 主密钥 badge（ProviderEditor）: 8 语言 `keyPrimaryBadge` 标签 + 行样式 + 垂直居中 + 冷却倒计时 live 刷新。
  - fallback-key 行: 拖拽手柄 + 行内状态圆点 + live 冷却倒计时；key-state refs 每次 reader 调用 live 重算（provider 热更新后 badge 读最新 ref 集合，无 stale）。
  - fallback-key 池上限解除（unbounded）。
- **429 限流恢复时刻提示落地冷却**（packages/llm/llm-pi-ai + packages/client/ui-settings-models）:
- - 引擎解析 429 响应体里的恢复时刻（"Try again after 10:10:10" 时钟式 / "every 5 minutes" 窗口式）写入密钥轮换冷却（无提示时 60s 起步）。
  - 每 provider 可配 `keyStateTimezone`（模型设置 pi-ai 卡内控件，精选高频预设 + 自定义输入）：锁定服务商报时刻的时区，留空按 UTC 解读；无效 IANA 时区名在写时即拒。
  - 修复 ab89ea59 存量的 keyPrimary/keyRequests locale 缺键（CI client tsc 门禁 429 时区改动前即红）。
- **密钥轮换生态全链路审计**（第六/九/十轮只读审计结案）: resolveApiKey 组合态 / QUOTA settle 双点 / endpointFuses 读写对称 / reference-updated 清排除联动 / reader 幂等去重 / 持久化竞态自愈 / credentials-local 写路径 / keyStateReaders 生命周期 / 401 walk in-flight 边界 —— 全部无新缺陷。
- **请求身份（UA 设置）分组框 + 可编辑下拉重设计**（packages/client/ui-settings-models）:
  - 修复 6a3885ed 恢复远端树时整块抹掉的 requestIdentity 样式（字体回落默认 16px、预设按钮变浏览器原生样式）。
  - 预设 chip 的 querySelector 按本地化文案找 input 的脆弱写法改为 input + datalist 可编辑下拉（对齐同文件时区控件范式，任意 RFC 9110 合法值可手输，locale 改动不再碎）。
  - 整块收进 provider 行同款卡片分组框（--dsw-alias-* token，行节奏与 rowCard 一致），标题 13px / 说明 12px 回落原设计。
- **429 冷却简化 + 限流轮内就地轮换**（packages/llm/llm-pi-ai）:
  - 移除 429 指数翻倍阶梯与 2h 封顶：冷却窗口 = 服务商提示（无提示 60s 地板）+ 有界 jitter，单次 429 定长、不随连续命中增长；全冷却池的回退顺序改为严格的引用声明序。
  - 修复 429/QUOTA 命中后会话停住的问题：带恢复时刻提示的 429 在默认重试策略里超过 backoff 上限时直接放弃（会话终止），即使池内还有可用密钥。现与 401 就地轮换同款处理——本轮尚未流出内容时，被冷却的密钥就地换到下一个可用密钥续跑本轮；池内无可用引用（全冷却/全排除）才保留原始 429/QUOTA 终局交给重试策略，且不会落到仍冷却的密钥上重复限流。

## 累计改动（自上游基线 841f76d3，含 0.2.3-alpha.3 已交付项）

- 品牌: DSH Desktop（productName / 窗口标题 / 卸载显示名 / wordmark / 安装包产物名 dsh-desktop-*）
- 遥测: 宿主环境固定注入 DSH_TELEMETRY_DISABLED=1，发行构建不带官方遥测
- 更新: 删除应用菜单「检查更新」项；更新弹窗改由渲染端 updatesOpen IPC 唤起（openUpdatePrompt 保留）
- 启动: 开窗即显官方 boot 占位页（深色首帧，NEXT LOADING_STYLE 照搬，后台并行起后端）
- 首装: 直进工作区不弹登录窗；签出/过期留在工作区（in-app 账号菜单 + Toast），完全对齐 NEXT
- 集成 8 个社区插件开箱默认开（dshmarket / dsh-better-sidebar / ds-harness-remote 3 个强调插件进 Official 组置顶，其余 5 个进 Installed 组）；已移除 billion-context 与 dsh-cool-theme
- 构建管线（fork 侧 .github/workflows/dsh-win-unsigned-public.yml）: 公共 windows-2025 runner、仅上传 NSIS exe、每日自动发布 GitHub Release（RELEASE_NOTES.md 按 UTF-8 显式读取，免中文乱码）

## 注意事项

- 未签名社区构建: SmartScreen / 杀毒按常规处理（NSIS 报"未知发布者"）。
- 上游升级: `git pull origin master` 后跑 `pnpm install --frozen-lockfile`（lockfile-only 兜底），重新 dispatch 本 workflow 出包。
