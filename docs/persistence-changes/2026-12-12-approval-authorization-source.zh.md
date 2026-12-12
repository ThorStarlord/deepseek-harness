---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-approval-authorization-source

[English](2026-12-12-approval-authorization-source.md) | 中文

## 概述

为审批审计事件增加可选的 authorization 来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-approval-authorization-source
baseline: false
changes:
  - root: "event:approval/asked"
    previous: "2026-09-11-initial"
    after: "15e3e09f9b3c029c0068338fd6296a813ef09e9f293e1b0455e68d39e15b8483"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "dab1e89211e4d4ce641914fca8332af163343ead0764d21c622b74e811a6890b"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

不带 authorization 的既有记录仍然有效，表示由交互式应答者作出决定。新记录只在委托自主权或 policy-never 结果中写入该字段；outcome 与 id 不变，忽略该字段的读取方行为与之前一致。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/interaction/user-approval/tests/approval.spec.ts：36 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
