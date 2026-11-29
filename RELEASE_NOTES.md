# DSH Desktop · Windows x64 · 社区个人版

- 上游基线: deepseek-ai/deepseek-harness @ `841f76d3`（构建版本 0.2.3-alpha.3；构建 SHA、安装器与日志见页首 Build 段）

## 累计改动（自上游基线 841f76d3）

- 品牌: DSH Desktop（productName / 窗口标题 / 卸载显示名 / wordmark / 安装包产物名 dsh-desktop-*）
- 遥测: 宿主环境固定注入 DSH_TELEMETRY_DISABLED=1，发行构建不带官方遥测
- 更新: 删除应用菜单「检查更新」项；更新弹窗改由渲染端 updatesOpen IPC 唤起（openUpdatePrompt 保留）
- 启动: 开窗即显官方 boot 占位页，后台并行起后端（NEXT 行为，声明式设计；导航 promise 由 reconcileBackend 复用）
- 构建管线（fork 侧 .github/workflows/dsh-win-unsigned-public.yml）: 公共 windows-2025 runner、仅上传 NSIS exe、每日自动发布 GitHub Release（RELEASE_NOTES.md 按 UTF-8 显式读取，免中文乱码）

## 注意事项

- 未签名社区构建: SmartScreen / 杀毒按常规处理（NSIS 报"未知发布者"）。
- 上游升级: `git pull origin master` 后跑 `pnpm install --frozen-lockfile`（lockfile-only 兜底），重新 dispatch 本 workflow 出包。
