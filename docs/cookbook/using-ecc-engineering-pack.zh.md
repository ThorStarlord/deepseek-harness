# 使用可选 ECC 工程集成包

[English](using-ecc-engineering-pack.md) | 中文

## 概述

[可选集成包](../../apps/cli/config/examples/ecc-engineering/engineering.patch.yml)将六项 ECC 能力适配到现有 DSH Skill provider 和受限评审者。不启用 hook，不原样引入上游 agent 定义，不安装其他运行时，不改变默认 Profile，也不选择新模型。各 Skill 的归因固定上游修订；[MIT 许可证](../../apps/cli/config/examples/ecc-engineering/LICENSE)随适配材料提供。

## 启用本地 Web Profile

使用经过评审的此 DSH 分支 checkout 与兼容的本地 DSH 安装。源码 checkout 是所有者选定的可信 Skill 根目录；不得将变量指向未经评审或可变的第三方 checkout。在 checkout 根目录的 PowerShell 中，候选启动顺序为：

```powershell
$pack = Join-Path (Get-Location) "apps/cli/config/examples/ecc-engineering"
$env:DSH_ECC_ENGINEERING_SKILLS = (Resolve-Path (Join-Path $pack "skills")).Path
dsh --profile web --patch (Join-Path $pack "engineering.patch.yml") --dump-config
dsh --profile web --patch (Join-Path $pack "engineering.patch.yml")
```

检查组合配置及 stderr，确认唯一的 `ecc-engineering-skills` 条目及预期绝对路径；配置输出成功不等于运行时测试。确认配置正确后再启动 Profile。在 Web 工作区打开目标仓库。不得仅为试用此候选而替换运行中的生产 Host。

## 使用选定能力

| Skill | 目标用途 |
| --- | --- |
| `ecc-regression-first` | 能识别缺陷的回归测试与聚焦 RED/GREEN 证据。 |
| `ecc-verification` | 仓库特定证据及完成声明校准。 |
| `ecc-security-review` | 聚焦信任界限与授权评审。 |
| `ecc-change-impact` | 基于可执行证据的变更前影响映射、显式未知项及变更后差异核对。 |
| `ecc-harness-construction` | Agent 工具空间、观测、恢复与上下文预算设计。 |
| `ecc-packet-review` | 对捕获修改包进行 TypeScript 或 JavaScript 专家判断。 |

前五项在适当时指导普通编程目标。通过现有 Web 评审命令请求专家时，使用 `/review Load ecc-packet-review and review TypeScript defects`。评审者必须保留现有 `code-reviewer` 仅允许 Skill loader 的限制。检查加载正文、provider 与返回发现；目录中存在条目并不证明实际使用。现有项目或 preset Skill 名称可能遮蔽全局条目。集成包使用不同名称且不覆盖它们。

## 验证与停用

生产 Loader fixture 具有默认关闭及选择启用的案例，并使用实际捕获的 Git 修改包。其设计用于检查 ECC 各 Skill 的目录可见性与固定上游归因、专家加载、带来源的植入缺陷发现、现有项目及用户 Skill、陈旧来源检测，以及 shell、写入、委派与权限工具拒绝。模型是确定性的：此测试可建立接线与限制证据，但不能证明独立工程判断或真实模型收益。候选尚未在所有者安装的 Windows Host 中实际运行。不得依据测试源码宣称通过验证。

真实使用验证应采用小型获授权的真实代码修改，并保留普通 DSH 基线。记录加载的 Skill、真实缺陷或成果、检查与干预，仅在决策需要时进行比较。使用现有模型和评审策略。下次启动移除 patch 即停用集成包；配置不创建新权限、服务或持久工作状态。

## 来源与范围

指导适配自 [ECC TDD](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/tdd-workflow/SKILL.md)、[验证](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/verification-loop/SKILL.md)、[安全评审](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/security-review/SKILL.md)、[变更影响](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/change-impact/SKILL.md)、[harness 构建](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/agent-harness-construction/SKILL.md)及[TypeScript 评审者](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/agents/typescript-reviewer.md)，而非复制 Claude 专用工具名称、自动评审关卡或模型设置。原生注册表、项目指令、权限、评审命令及 Session 历史仍为职责归属机制。集成包是[fork 基础](../fork-foundation.zh.md)的可独立回退后续增量，而非 Superagent v1 的前提或完整 ECC2 控制平面集成。
