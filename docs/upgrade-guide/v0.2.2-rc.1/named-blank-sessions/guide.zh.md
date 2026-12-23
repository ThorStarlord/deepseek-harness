---
kind: upgrade-guide
description: "显式用户重命名会结束 Session 的临时空白状态，使其成为普通 Session。"
---

# 已命名的空白会话成为普通会话

[English](guide.md) | 中文

## 变更

对原本空白的 Session 执行显式 `session.rename` 后，该用户标题会被固定，临时空白状态结束。`sessionListMetadata.blank` 变为 false，该已命名 Session 会作为普通列表行和搜索条目出现，`session.create` 也不再将其复用为空白草稿。自动、回退和提供方生成的标题不会改变空白状态。

## 迁移

1. 若客户端依赖“重命名空白草稿后继续将其作为新会话占位符复用”，请停止命名草稿；改为新建空白 Session。
2. 在用户来源的 `session/title` 之后检查 `sessionListMetadata.blank` 的消费者应预期 false，并按已命名历史处理该 Session。
3. 不更改持久化 Session 数据；现有空白 Session 在开始轮次或被用户重命名之前仍为空白。
