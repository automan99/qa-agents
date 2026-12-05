# 资产格式规范

本仓库的规则、目录、知识和模板按“谁消费”选择格式，避免同一类资产混用多种格式。

## 三分法

| 格式 | 用途 | 典型资产 |
|---|---|---|
| **JSON** | 机器契约、交换格式、标准 schema | `schemas/*.json`、`runtime/capabilities/*.json`、生成的 `methods/catalog.json` |
| **YAML** | 人工编写、机器执行的结构化配置 | `rules/**/*.yaml`、`coverage/catalog.yaml`、`orchestration/dag/*.yaml`、`runtime/profiles/*.agent.yaml`、`experience/**/*.yaml`、`skills/registry.yaml` |
| **Markdown + frontmatter** | 叙述性内容；frontmatter 保存少量机器字段 | `skills/*/SKILL.md`、`methods/<group>/<id>/METHOD.md`、`runtime/prompts/*.md` |

判断标准：

- 机器要**校验、门禁、哈希或交换**的数据：用 JSON 或 YAML，不要用 Markdown。
- 机器只读取少量字段、主体是给人或 agent 读的说明：用 Markdown + YAML frontmatter。
- 需要按作用域/优先级加载、合并、做机器检查的配置：用 YAML。YAML 支持注释和中文多行，比 JSON 更适合人工维护。
- 叙述性文档、prompt、方法说明：用 Markdown。**不要**把规则写成 Markdown 再自造解析器，这会让确定性门禁链依赖模糊解析。

## 方法目录

方法目录的源文件按分组和方法拆分：

```
methods/
  manifest.yaml                   # 目录级元数据，如 catalog_version
  catalog.json                    # 生成物，供 CLI/console/DSH 读取，勿手改
  functional/
    boundary-value/
      METHOD.md                   # 方法源文件
    exception/
      METHOD.md                   # kind: guide，跨类别的说明，不进入 catalog
  combinatorial/
    pairwise/METHOD.md
  data/
  exception/
  dfx/
  exploratory/
```

`METHOD.md` 的 frontmatter 字段：

```yaml
---
id: boundary-value              # 必填，必须等于目录名，kebab-case
name: 边界值分析（Boundary Value Analysis）  # 必填，显示名
group: functional               # 必填，必须等于分组目录名
description: 一句话说明          # 必填，进入 catalog
guidance: 如何使用该方法的指导     # 必填，进入 catalog
signals: [boundary]             # 可选，方法选择信号
requires_info: []               # 可选，选择后仍需要补充的信息
status: active                  # 可选，默认 active；非 active 不会被选中
order: 2                        # 可选，catalog 排序；缺省按 id 排在最后
kind: method                    # 可选，method（默认）或 guide
---
```

正文写人类可读内容。`kind: guide` 的文件只注册为技能/说明，不进入方法目录。

### 新增或修改方法

1. 新建 `methods/<group>/<id>/METHOD.md`，填好 frontmatter 和正文。
2. 重新生成机器目录：

   ```bash
   node --import tsx tools/atd/method_catalog.ts
   ```

3. 校验目录是否与源文件同步：

   ```bash
   node --import tsx tools/atd/method_catalog.ts --check
   ```

`tools/atd/tests/test_method_catalog.test.ts` 会在测试中做同样的同步校验；忘记重新生成会直接失败。

## 规则文件

规则继续使用 YAML，一条规则一个文件：

```
rules/global/QA-COV-101.yaml
rules/domain/<domain>/<rule>.yaml
rules/project/<project>/<rule>.yaml
rules/user/<user>/<rule>.yaml
```

必须包含 `id`、`name`、`scope`、`type`、`instruction`；`validation` 中的名称由工具平面映射到机器检查。规则的服务对象是门禁和 agent，不是纯文档，因此不改成 Markdown。

## YAML 约定

- 显式声明类型，不依赖隐式转换。特别是 `yes` / `no` / `on` / `off`、八进制、日期等标量在 YAML 1.1（PyYAML）与 1.2（Node `yaml`）之间语义不同。
- 需要布尔值就写 `true` / `false`；需要字符串就加引号或确保不会被解析成数字/布尔/空值（例如 `id: 'null'`）。
- 长文本使用单行 plain scalar 或 `|` 块；方法说明统一放在 `METHOD.md` 正文，不塞进 frontmatter 的多行字符串。
- 同一类资产只使用一种格式。新增格式前先更新本文档。
