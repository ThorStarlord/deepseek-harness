---
kind: upgrade-guide
description: "SDK 查询路由上不可用的 `/activity` 命令会被拒绝，而不是变成模型提示词。"
---

# 不可用的 Activity 命令会被拒绝

[English](guide.md) | 中文

## 变更

当接收 profile 未注册 Home Activity 命令时，`session/query` 现在会拒绝以 `/activity` 开头的文本输入。此前该输入会落入普通提示词队列，并可能启动模型轮次。已注册的 `/activity` 命令与普通提示词保持不变。底层 `session/prompt` 路由仍接受原始文本，不执行 slash command 路由。

## 迁移

1. 通过 `session/query` 发送 `/activity` 的客户端若期望执行管理命令，必须确保 profile 挂载了 `@deepseek-ai/dsh-command-home-activity`。
2. 若原本有意将不可用的 `/activity` 输入作为普通提示词文本，请改用非命令输入或不同文本；管理前缀属于保留前缀。
3. 不更改持久化数据。
