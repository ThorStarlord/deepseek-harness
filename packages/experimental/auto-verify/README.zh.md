---
description: "对已编辑的包运行范围化类型检查与 lint 门禁，并在回合结束时提供次数受限的自动修复反馈。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-auto-verify

[English](README.md) | 中文

## 概述

`dsh-auto-verify` 会在回合中记录成功的代码编辑，并在回合即将结束时对所属工作区包运行范围化的 `tsc --noEmit` 与 `oxlint` 检查。检查失败且重试预算仍允许时，服务会把诊断结果注入回智能体，让智能体修复自己的改动。仅发生 Markdown 或其他非代码编辑时不会安排检查。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 安装到配置档

将此 bundle 安装到配置档，例如通过插件页面，或运行 `dsh plugin --profile <name> add @deepseek-ai/dsh-auto-verify`。该 bundle 会插入一条 `auto-verify` 行，挂载 `ctx.autoVerify`、它的生命周期监听器与 `/verify`。移除该 bundle 会移除这些贡献。

挂载该行需要 `commands` 和 `subprocess` 服务。

### 功能

成功的 `write`、`edit` 和 `apply_patch` 调用会为会话记录已编辑的代码文件。在回合即将结束时，服务会把每个文件解析到最近的、同时包含 `package.json` 和 `tsconfig.json` 的工作区包，对最多 `maxPackagesPerTurn` 个包运行范围化的 `tsc --noEmit` 和/或 `oxlint`，并在重试预算允许时把失败反馈注入回智能体。被编辑的根目录 `scripts/*.ts` 文件改为运行范围化的 `oxlint --type-aware --type-check` 检查，而不是包级 tsc 项目。Markdown 与其他非代码编辑不会安排检查。

使用 `/verify status` 检查设置与待处理编辑代码数量，使用 `/verify run` 手动检查这些待处理文件。

### 配置

`enabled`、`runTypecheck` 和 `runLint` 默认为 `true`。`maxRetriesPerTurn` 默认为 2，`maxPackagesPerTurn` 为 3，`timeoutMs` 为 30000，`maxOutputChars` 为 4000。生成的[配置目录](../../../docs/config-catalog.zh.md)列出可用字段与约束。

```yaml
- insert:
    - id: auto-verify
      name: '@deepseek-ai/dsh-auto-verify'
      config: {}
```

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

bundle patch 会插入 `auto-verify` 行。函数插件注册 `AutoVerifyService`、在 `tools/post-execute` 上记录编辑、在 `agent/turn-stopping` 上执行验证，并注册 `/verify`。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置模式、服务、监听器与 `/verify` 命令 |
| [`src/runner.ts`](src/runner.ts) | 范围化子进程检查与反馈格式化 |
| [`src/scope.ts`](src/scope.ts) | 编辑路径解析、包查找与重试跟踪 |
| [`src/types.ts`](src/types.ts) | 配置与结果类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

阅读这些页面了解本包使用的 harness 接口。

- [架构概览](../../../docs/architecture.zh.md) — 插件组合模型。
- [Cordis 入门](../../../docs/cordis-primer.zh.md) — 服务、事件与命令。
- [实验性包](../README.zh.md) — 本包组中的其他包。

-----

<a id="model-experience"></a>
## 模型体验

### 验证反馈注入

#### 模型看到的内容

当范围化检查失败且重试次数仍允许时，智能体会收到一条来源类型为 `auto-verify` 的用户角色消息。消息以 `[Auto-verify gate — attempt N/M]` 开头，列出每个失败检查的种类、包、命令与退出状态，并包含截断后的诊断信息。

#### Token 影响

每回合最多注入 `maxRetriesPerTurn` 次反馈（默认 2），每次向下一模型请求增加一条文本消息。每个失败项的诊断信息长度受 `maxOutputChars` 限制（默认 4000）。该门禁不会发起单独的 LLM 请求。

#### KV 缓存影响

注入的反馈会成为对话历史的一部分，并改变后续请求的前缀；不存在独立的模型请求或缓存保证。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

- **等待检查** — 验证在 `agent/turn-stopping` 中运行，较慢的检查会延迟回合结束。验证错误会记录为警告，不会使回合失败。
- **仅代码编辑** — 只有对受支持的 TypeScript/JavaScript 扩展名执行的成功 `write`、`edit` 与 `apply_patch` 调用会安排检查。Markdown 编辑、由 shell 创建的改动以及不支持的编辑工具不会被跟踪。
- **整包检查** — 每个已编辑文件会安排其所属包的已配置 `tsc --noEmit` 与 `oxlint` 命令；检查不会缩小到改动文件。最多检查 `maxPackagesPerTurn` 个包。
- **建议性重试上限** — 在一个回合中注入 `maxRetriesPerTurn` 条反馈后，后续失败会返回给调用方，但不再注入。
- **包查找** — 只有祖先包同时包含 `package.json` 与 `tsconfig.json` 时才会检查该文件；被跳过的文件不会留下验证记录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
