---
name: omission-hunt
description: 遗漏狩猎：独立评审第一遍，从来源 IR 与目录独立推导覆盖义务，禁止读取设计侧台账、测试点和用例，输出 review-obligations.json（omission hunt, independent review, omission）。
version: 2.0.0
---

# 遗漏狩猎（Omission Hunt）

## 目的

遗漏狩猎是独立评审的**第一遍**。评审员在净化输入上，从来源重新推导“应该测什么”，
用来发现设计侧台账、测试点和用例没有覆盖到的义务。第二遍才做证据与九项质量标准评审。

本遍的输出是 `review-obligations.json`。评审员产生的每条义务都必须进入台账并获得
处置；未处置即 blocker。

## 独立性边界（硬性）

允许读取（只读，且**只能**来自净化后的 `review-input/`）：

- `review-input/` 中的来源 IR：Requirement IR、Business Rule IR、Interface IR、
  Test Model IR、Risk IR；
- `review-input/` 中的覆盖项目录（sanitized 副本）；
- `review-input/` 中显式净化的项目/领域规则事实；
- `review-input/` 中的经验事实（**仅当** sanitizer 将它放入该目录）；
- 本技能与 `test-design-checklist` 的方法说明（不读取仓库其他路径）。

不得直接读取 `review-input/` 之外的仓库文件；目录、规则或经验事实若未进入
`review-input/`，视为不可用，不得绕过 sanitizer 自行读取。

禁止读取：

- `coverage-obligation-ir.json`（设计侧台账）；
- `coverage-disposition-ir.json`（N/A/pending 提议）；
- `test-point-ir.json`（测试点）；
- `test-case-ir.json`（测试用例）；
- `coverage-waiver.json`、`review-report.json` 草稿、设计者推理或思维链；
- 其他评审员的意见或历史评审结论。

若路径防护失效、被暴露了上述文件，或发现输入目录混入设计侧产物：立即停止推导，
报告 `independence_violation` 与发现的路径，不做“看过再忘掉”的自我声明。

## 流程

1. **确认输入清单**：记录实际读取的文件与 SHA-256；所有输入必须位于
   `review-input/`，确认不含禁止文件，也不直接读取仓库其他路径。
2. **枚举来源对象**：需求、验收标准、业务规则、接口 operation、状态模型、
   角色/权限、数据实体、事件契约、时间字段、文件字段、非功能声明、风险。
3. **逐族套用清单**：用 `test-design-checklist` 的 SFDIPOT、CRUD、角色矩阵、
   状态×事件、输入校验、时间、i18n、接口、事件、文件、NFR、OWASP 子集，
   为每个对象识别覆盖项。
4. **生成候选义务**：每条候选必须有：
   - `family`、`dimension_id`、`coverage_item`、`technique`；
   - `target` 对象：携带能区分实例的判别字段（state/event、role/action/owner、
     条件向量、response 状态码等），不能把它们压进 `coverage_item`；
   - `source_refs`（对象数组；稳定 document_id/路径与对象 ID，不含版本依赖）；
   - `rationale`：为什么来源要求测它；
   - `risk_level`：LOW/MEDIUM/HIGH/CRITICAL 或推导依据；
   - `required_evidence`：完成它需要哪些可核对字段；
   - `expected_values`（可选）：可推导的期望值；
   - `confidence`：`high` / `medium` / `low`。
5. **自去重**：对同一 `target | dimension | coverage_item` 只保留一条；
   近似重复合并并记录合并原因。
6. **标注信息缺口**：谓词适用但来源形状缺失时，产出 `pending_info` 候选
   （`*_MISSING`），不要猜测具体阈值、状态或错误码。
7. **输出审查清单**：列出读过的文件、遗漏风险、无法判断项与建议的处置方式。

`obligation_id` 由评审员按与工具相同的稳定公式从 `target | dimension_id |
coverage_item` 计算：

```text
COB-<FAMILY>-<sha256(typed_target_key | dimension_id | coverage_item)[:12]>
```

评审员**不得**从设计侧台账复制 ID，也不得读取台账来“对齐”；工具合并时按
`obligation_id` 与 `target` 去重，发现冲突即报告。

## 输出 `review-obligations.json`

```json
{
  "artifact_type": "review_obligations",
  "schema_version": "1.0",
  "source_refs": [{"path": "review-input/requirement-ir.json", "sha256": "..."}],
  "obligations": [{
    "obligation_id": "COB-PERM-7a1b2c3d4e5f",
    "family": "permission",
    "dimension_id": "OWNERSHIP",
    "coverage_item": "other_user_resource",
    "technique": "permission-matrix",
    "target": {"role": "ROLE-CLERK", "action": "cancelOrder", "owner": "other"},
    "risk_level": "HIGH",
    "required_evidence": [{"field": "role"}, {"field": "action"},
                          {"field": "owner"}, {"field": "expected_result"}],
    "source_refs": [{"id": "REQ-ORDER-001"}, {"id": "BR-ORDER-040"}],
    "rationale": "普通客服取消他人订单必须被拒绝",
    "confidence": "high",
    "pending_info": null
  }],
  "notes": []
}
```

公共外层字段（artifact envelope）由代理按项目约定补齐。`pending_info` 非空时表示
信息缺口，写 `missing_field` 与所需责任人，不写臆造值。

## 自检清单

- [ ] 我只看过允许清单内的输入，并记录了 SHA-256。
- [ ] 我没有读取台账、测试点、用例、处置提议或豁免。
- [ ] 我为每个来源对象检查了适用谓词，而不是只挑显眼功能。
- [ ] 每条义务都有可用于复算 ID 的 `target` 与来源引用。
- [ ] 我检查了非法迁移、拒绝路径、错误体、边界外侧和时间/时区。
- [ ] 缺信息时我写 `pending_info`，没有猜阈值或行为。
- [ ] 我已自去重，没有把同一实例拆成多条近似义务。
- [ ] 我的 `obligation_id` 由稳定公式计算，没有从设计侧台账复制或手工编造。

## 反例

- 打开 `test-point-ir.json` “参考一下”再推导 → 独立性失效，评审不可采信。
- 只复述设计侧已有的测试点，没有新增任何独立义务 → 遗漏狩猎没有发生。
- 看到状态模型就写“验证状态流转”，没有逐条 `from × event` → 无法核对。
- 发现来源缺时区，直接把时区猜成 UTC → 应产出 `pending_info`。
- 评审员手工构造 `obligation_id` 或从台账复制 ID，导致合并冲突被掩盖。
- 结论只写“覆盖良好”，没有可进入台账的义务与来源证据。
