# 规则（Rules）

共四种作用域，优先级从低到高：

```
global < domain < project < user
```

- **强制规则（Mandatory）**不能被更低作用域替换或削弱；遇到冲突就报冲突，别偷偷挑一条。
- **默认规则（Default）**可以由更高作用域覆盖，覆盖方式可以是同一 ID，或者使用声明了 `overrides: [rule-id]` 的规则。
- **补充规则（Supplementary）**用于追加约束。
- **禁止规则（Forbidden）**用于禁止某种指令或方法。

工具平面负责校验规则、解析优先级，并执行可机器检查的校验。评审员负责评估无法机器检查的规则，并且必须引用规则 ID。

## 分层加载

`select-rules` 和 `check-rules` 会按 `global/`、`domain/`、`project/`、`user/` 加载规则树，并验证每条规则声明的 `scope` 与其所在目录一致。对不上就直接报错。两个命令默认使用全部四种作用域；用可重复的 `--scope` 缩小选择范围，用 `--facts` 提供条件事实。

`--rules-root` 也可以重复：低优先级的内置规则根在前，可写的项目覆盖根在后。控制台用这种方式同时读取插件内置规则（只读）和项目覆盖层；写入只发生在覆盖层。编辑内置规则时，控制台写入同 ID 的 `project` 作用域规则，内置文件保持不变。

```bash
node --import tsx tools/atd/cli.ts select-rules \
  --rules-root rules \
  --rules-root ../project/rules
```

强制规则冲突会输出到 stderr，也可以写成结构化 JSON：

```bash
node --import tsx tools/atd/cli.ts select-rules \
  --rules-root rules \
  --report .atd/rule-conflicts.json
```

当某条强制规则可能被更高作用域削弱时，`check-rules` 会写出 `gates/rule-conflicts.json`。更低作用域可以用同一 ID，或通过 `overrides: [rule-id]` 覆盖 `default` 规则。

无法解析的 YAML、缺少 ID 的规则，以及指向未知规则 ID 的 `overrides` 都会被报出来，不会悄悄跳过。`priority` 必须是整数，`overrides` 必须是列表。

## 可机器检查的校验

- `requirement_source_refs_non_empty`
- `business_rule_source_refs_non_empty`
- `case_expected_results_non_empty`
- `boundary_point_exists_for_boundary_requirement`
- `forbidden_terms_absent` —— 用于 `type: forbidden` 规则；扫描产物 JSON 中 `terms` 里的每个词，可由 `artifact_types` 限定范围。

示例：

```yaml
id: QA-NO-VECTOR-ONLY
type: forbidden
validation: [forbidden_terms_absent]
terms: [vector_only]
artifact_types: [strategy_ir]
```
