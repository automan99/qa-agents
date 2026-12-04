# 测试覆盖与用例质量定义 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 ATD 从“需求碰过就算覆盖”升级为“覆盖义务逐条处置、用例质量逐项可判定”的可审计测试设计系统。

**Architecture:** 新增 `coverage/catalog.yaml` 作为受治理的覆盖项目录；`tools/atd/coverage.py` 从 Requirement/Business Rule/Interface/Test Model IR 确定性生成覆盖义务台账；测试点/用例通过稳定 ID 与证据关联；`tools/atd/waiver.py` 负责人工豁免；规则引擎、门禁、CLI、技能与评估全部围绕台账扩展。

**Tech Stack:** Python 3.11+、jsonschema>=4.19、PyYAML>=6.0、unittest；无新增运行时依赖。

**Spec:** `docs/superpowers/specs/2026-12-04-test-coverage-quality-definition-design.md`

## Global Constraints

- Python 3.11+；仅使用标准库 + `jsonschema` + `PyYAML`，不新增依赖。
- 工具平面必须确定性：相同输入产生相同义务 ID、顺序、覆盖率与门禁结论；不调用 LLM。
- 代理只写草稿产物；ID、覆盖率、门禁、生命周期、台账由工具平面独占。
- 不生成、不执行测试代码。
- 机器标识符保持英文；人读文档用中文。
- 旧运行使用 `coverage_profile: legacy`，新运行默认 `coverage_profile: obligation-v1`。
- 强制规则不可被 `enabled: false` 或更低作用域降级；豁免只能由人工 CLI 批准。
- 所有现有测试必须继续通过；新增测试使用 `unittest`。
- 覆盖率数字只能来自工具平面；代理不得自报。

## Review Focus

1. **A1/A4 结构化形状缺失**：谓词适用但 `boundaries`/`transitions`/`permissions` 等缺失时，必须生成 `pending_info` 义务，不能静默生成 0 条；测试落在 Task 2/3/4/5。
2. **来源变更后的旧证据**：文档或模型变更后，旧义务必须变 `stale`，旧用例证据不得继续算 coverage；测试落在 Task 6。
3. **代理自证**：证据必须按值匹配、`intent_hash` 由工具计算、waiver 密钥不在代理环境；测试落在 Task 8/9/12。
4. **评审员独立性**：第一遍只能读净化后的 `review-input/`，路径防护必须阻止读取测试点/用例/台账；测试落在 Task 13。
5. **legacy 兼容**：v1 产物在 legacy profile 下不得被 v2 规则误杀；测试落在 Task 10/17。

---

### Task 1: 覆盖项目录格式与加载器

**Files:**
- Create: `coverage/catalog.yaml`
- Create: `tools/atd/coverage.py`
- Create: `tools/atd/tests/test_coverage_catalog.py`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `load_catalog(path: Path) -> dict`
  - `PREDICATES: dict[str, Callable[[dict, dict], bool]]`
  - `evaluate_predicate(name: str, artifacts: dict, target: dict) -> bool`
  - catalog 顶层字段：`catalog_version`、`defaults`、`predicates`、`families`
  - family：`id`、`dimensions[]`
  - dimension：`id`、`technique`、`applies_when`、`coverage_items[{id,label}]`、`required_evidence[{field,match?,source?}]`、`risk_tiers{CRITICAL|HIGH|MEDIUM|LOW: all|list}`

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path

from tools.atd.coverage import load_catalog, load_catalog_dict

ROOT = Path(__file__).resolve().parents[3]


class CoverageCatalogTest(unittest.TestCase):
    def test_repo_catalog_loads_initial_families(self):
        catalog = load_catalog(ROOT / "coverage" / "catalog.yaml")
        self.assertEqual(catalog["catalog_version"], "1.0.0")
        self.assertEqual(
            {family["id"] for family in catalog["families"]},
            {"requirement", "functional", "boundary", "exception"},
        )

    def test_duplicate_dimension_id_is_rejected(self):
        path = ROOT / "coverage" / "catalog.yaml"
        catalog = load_catalog(path)
        catalog["families"][0]["dimensions"].append(
            dict(catalog["families"][0]["dimensions"][0])
        )
        with self.assertRaises(ValueError):
            load_catalog_dict(catalog)

    def test_unknown_predicate_is_rejected(self):
        path = ROOT / "coverage" / "catalog.yaml"
        catalog = load_catalog(path)
        catalog["families"][0]["dimensions"][0]["applies_when"] = "no_such_predicate"
        with self.assertRaises(ValueError):
            load_catalog_dict(catalog)
```

同时从 `tools.atd.coverage` 导入 `load_catalog_dict`；Step 3 实现它。

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_catalog -v`
Expected: FAIL，`ModuleNotFoundError` 或 `ImportError`。

- [ ] **Step 3: 实现目录与加载器**

`coverage/catalog.yaml` 初始包含 4 个 family：`requirement`、`functional`、`boundary`、`exception`。每个 dimension 的 `coverage_items` 与 `required_evidence` 按 spec §8.3 填写；`boundary/BVA` 初始 6 项（min/min_inside/min_outside/max/max_inside/max_outside）；`exception` 初始含 NULL/FORMAT/TYPE/RANGE/TIMEOUT/NETWORK/RETRY/PARTIAL/CONCURRENCY/RESOURCE/RECOVERY/CANCEL/DEPENDENCY。所有 `applies_when` 必须引用已注册谓词。

`coverage.py`：

```python
PREDICATES = {
    "always": lambda artifacts, target: True,
    "has_ordered_boundary": ...,
    "has_condition_combinations": ...,
    "has_state_model": ...,
    "has_roles": ...,
    "has_data_entity": ...,
    "has_parameter_model": ...,
    "has_interface_operation": ...,
    "has_exception_path": ...,
    "has_temporal_field": ...,
    "has_locale_field": ...,
    "has_file_field": ...,
    "has_event_contract": ...,
    "has_nonfunctional": ...,
    "has_security": ...,
    "has_history": ...,
}

def load_catalog_dict(catalog: dict) -> dict: ...
def load_catalog(path: Path) -> dict:
    return load_catalog_dict(yaml.safe_load(Path(path).read_text(encoding="utf-8")))
def evaluate_predicate(name: str, artifacts: dict, target: dict) -> bool: ...
```

校验：缺少 `catalog_version`/`families`、family/dimension/coverage_item 重复 ID、未知 `applies_when`、非法 risk tier、`risk_tiers` 不是 `all` 或列表 → `ValueError`。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_catalog -v`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add coverage/catalog.yaml tools/atd/coverage.py tools/atd/tests/test_coverage_catalog.py
git commit -m "feat: add coverage catalog loader"
```

---

### Task 2: 义务生成核心与 requirement/functional/boundary/exception

**Files:**
- Modify: `tools/atd/coverage.py`
- Create: `tools/atd/tests/test_coverage_generator.py`

**Interfaces:**
- Consumes: Task 1 的 `load_catalog`、`PREDICATES`、`evaluate_predicate`。
- Produces:
  - `compute_obligation_id(family: str, typed_target_key: str, dimension_id: str, coverage_item: str) -> str`
  - `typed_target_key(target: dict) -> str`
  - `determine_tier(artifacts: dict, target: dict, *, include_risk: bool = False) -> str`
  - `derive_obligations(artifacts: dict, catalog: dict, *, tier_override: str | None = None) -> list[dict]`

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path

from tools.atd.coverage import derive_obligations, load_catalog

ROOT = Path(__file__).resolve().parents[3]
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")
SOURCE = [{"document": "PRD-1", "version": "v1", "section": "1"}]


def boundary_artifacts(version="v1"):
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-1", "title": "amount", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "boundaries": [{
                    "id": "BND-1", "field": "amount", "value_type": "decimal",
                    "min": 200, "max": 1000,
                    "inclusive_min": True, "inclusive_max": True,
                }],
            }]
        }
    }


class CoverageGeneratorTest(unittest.TestCase):
    def test_boundary_items_are_complete(self):
        obligations = derive_obligations(boundary_artifacts(), CATALOG)
        items = {
            o["coverage_item"] for o in obligations
            if o["family"] == "boundary" and o["target"]["id"] == "REQ-1"
        }
        self.assertEqual(items, {
            "min", "min_inside", "min_outside",
            "max", "max_inside", "max_outside",
        })

    def test_missing_boundary_value_produces_pending_info(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["boundaries"][0].pop("min")
        obligations = derive_obligations(artifacts, CATALOG)
        pending = [o for o in obligations if o["status"] == "pending"]
        self.assertTrue(any(o["family"] == "boundary" for o in pending))
        self.assertTrue(all(o.get("question") for o in pending))

    def test_ids_are_stable_across_source_version_changes(self):
        v1 = derive_obligations(boundary_artifacts("v1"), CATALOG)
        v2 = derive_obligations(boundary_artifacts("v2"), CATALOG)
        self.assertEqual(
            [o["obligation_id"] for o in v1],
            [o["obligation_id"] for o in v2],
        )

    def test_deprecated_requirement_is_excluded(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["status"] = "deprecated"
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertFalse(any(o["target"]["id"] == "REQ-1" for o in obligations))

    def test_pending_confirmation_generates_pending_info(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["status"] = "pending_confirmation"
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(o["status"] == "pending" for o in obligations))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: FAIL，`derive_obligations` 未定义。

- [ ] **Step 3: 实现生成核心**

关键规则：

- `typed_target_key`：requirement → `requirement:<id>|field=<field>`；business_rule → `business_rule:<id>|condition=<n>`；exception → `requirement:<id>|exception=<text>`。
- `compute_obligation_id`：`COB-<FAMILY>-<sha256(typed_target_key|dimension_id|coverage_item)[:12]>`，family 大写。
- `determine_tier`：`P0→CRITICAL`、`P1→HIGH`、`P2→MEDIUM`、`P3→LOW`，再与 strategy `risk_level` 取最大；`include_risk=True` 时并入 `risk_ir`。
- `derive_obligations` 遍历 catalog family/dimension；用 `evaluate_predicate` 过滤；按 family 调用生成器。Task 2 只实现：
  - `requirement`：每条 active requirement + 每条 acceptance criterion；
  - `functional`：有效/无效分区（requirement.inputs、boundaries、exceptions 存在时）；
  - `boundary`：每个 boundary 的 min/min_inside/min_outside/max/max_inside/max_outside；缺失值 → `pending` + `question`；
  - `exception`：`requirement.exceptions` 与 rule exceptions 的每条；缺失阈值类信息（timeout/retry/resource）→ `pending`。
- 排序：`(family, typed_target_key, dimension_id, coverage_item)`。
- `deprecated` 不生成；`pending_confirmation` 生成 `pending` 义务并带 `question`。
- 每个义务包含 `obligation_id`、`origin: "catalog"`、`family`、`dimension_id`、`coverage_item`、`technique`、`target`、`risk_level`、`required_evidence`、`expected_values`、`source_refs`、`status`、`covered_by: {test_point_ids: [], test_case_ids: []}`、`disposition: null`。

`expected_values` 由生成器按维度推导，例如：

```python
{"boundary_field": "amount", "boundary_value": 200}
{"from_state": "PAID", "event": "CANCEL", "to_state": "CANCELLED"}
{"role": "CLERK", "action": "cancelOrder", "owner": "other", "expected_result": "deny"}
{"operation_id": "IF-ORDER-API.createOrder", "expected_status": 400}
```

无法推导期望值的维度（安全、可用性、可观测性）不写 `expected_values`，对应 `required_evidence` 使用 `present`/`non_empty`，交给评审员判断。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: PASS（5 tests）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/coverage.py tools/atd/tests/test_coverage_generator.py coverage/catalog.yaml
git commit -m "feat: generate requirement, functional, boundary and exception obligations"
```

---

### Task 3: decision/state/permission 义务

**Files:**
- Modify: `coverage/catalog.yaml`
- Modify: `tools/atd/coverage.py`
- Modify: `tools/atd/tests/test_coverage_generator.py`

**Interfaces:**
- Consumes: Task 2 的 `derive_obligations` 与 `determine_tier`。
- Produces: 新增 family `decision`、`state`、`permission` 的生成。

- [ ] **Step 1: 追加失败测试**

```python
def state_artifacts():
    return {
        "test_model_ir": {"models": [{
            "id": "TM-STATE", "type": "state_transition",
            "description": "order lifecycle",
            "states": ["CREATED", "PAID", "CANCELLED"],
            "transitions": [
                {"id": "TR-1", "from_state": "CREATED", "event": "PAY",
                 "to_state": "PAID", "side_effects": []},
                {"id": "TR-2", "from_state": "PAID", "event": "CANCEL",
                 "to_state": "CANCELLED", "side_effects": ["refund"]},
            ],
        }]},
        "requirement_ir": {"requirements": [{
            "id": "REQ-STATE", "title": "order", "description": "d",
            "type": "functional", "priority": "P1",
            "acceptance_criteria": ["ok"], "source_refs": SOURCE,
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active", "states": ["CREATED", "PAID", "CANCELLED"],
        }]},
    }


class StateDecisionPermissionTest(unittest.TestCase):
    def test_all_states_transitions_and_invalid_transitions(self):
        obligations = derive_obligations(state_artifacts(), CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "state"}
        self.assertTrue({"state", "transition_valid", "transition_invalid"} <= items)
        invalid = [
            o for o in obligations
            if o["family"] == "state" and o["coverage_item"] == "transition_invalid"
        ]
        self.assertGreaterEqual(len(invalid), 3)  # 每个状态 × 每个事件

    def test_permission_matrix_includes_other_owner(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-PERM", "type": "role_permission",
                "description": "cancel order",
                "roles": ["CLERK", "CUSTOMER"],
                "permissions": [{
                    "role": "CLERK", "action": "cancelOrder",
                    "resource": "order", "ownership": "other",
                    "effect": "deny",
                }],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-PERM", "title": "cancel", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active", "roles": ["CLERK", "CUSTOMER"],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        perm = [o for o in obligations if o["family"] == "permission"]
        self.assertTrue(any(o["coverage_item"] == "deny_other" for o in perm))

    def test_decision_table_rules_are_one_obligation_each(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DEC", "type": "decision_table",
                "description": "discount",
                "conditions": [{"name": "vip", "values": [True, False]}],
                "rules": [
                    {"id": "R-1", "when": {"vip": True}, "actions": ["discount"]},
                    {"id": "R-2", "when": {"vip": False}, "actions": ["no_discount"]},
                ],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-DEC", "title": "discount", "description": "d",
                "type": "functional", "priority": "P2",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        rules = {
            o["target"]["rule"] for o in obligations
            if o["family"] == "decision" and o["coverage_item"] == "rule"
        }
        self.assertEqual(rules, {"R-1", "R-2"})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: 新增 3 个测试失败。

- [ ] **Step 3: 扩展目录与生成器**

在 catalog 增加：

- `decision`：RULE、ACTION、IMPOSSIBLE、CONFLICT；`applies_when: has_condition_combinations`。
- `state`：STATE、TRANS-VALID、TRANS-INVALID、TRANS-PAIR、GUARD、SIDE-EFFECT、TERMINAL、ROUND-TRIP；`applies_when: has_state_model`。
- `permission`：ALLOW、DENY、OWNERSHIP、ESCALATION、UNAUTHENTICATED、CROSS-TENANT；`applies_when: has_roles`。

生成器：

- `state`：每个 state 一条 `state`；每条 transition 一条 `transition_valid`；每个 `(state, event)` 组合中非法组合一条 `transition_invalid`；有 guard 的 transition 一条 `guard`；有 side_effects 的 transition 一条 `side_effect`；终态一条 `terminal`。
- `decision`：每条 rule 一条 `rule`；每个 action 一条 `action`；缺失组合（条件值笛卡尔积减去 rule 覆盖）一条 `impossible`；同一条件向量多条规则 → `conflict`。
- `permission`：每个 role×action×ownership 一条；`effect=allow` → `allow`，`deny` → `deny`；owner=other → `deny_other`；有角色无权限声明 → `deny`；`unauthenticated` 与 `cross_tenant` 在 tier HIGH/CRITICAL 时生成。
- 结构化形状缺失（例如 state 有 states 无 transitions）→ `pending` + `question`，不静默跳过。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: PASS（8 tests）。

- [ ] **Step 5: 提交**

```bash
git add coverage/catalog.yaml tools/atd/coverage.py tools/atd/tests/test_coverage_generator.py
git commit -m "feat: generate decision, state and permission obligations"
```

---

### Task 4: data/interface 义务

**Files:**
- Modify: `coverage/catalog.yaml`
- Modify: `tools/atd/coverage.py`
- Modify: `tools/atd/tests/test_coverage_generator.py`

**Interfaces:**
- Consumes: Task 2/3 的生成框架。
- Produces: 新增 family `data`、`interface`。

- [ ] **Step 1: 追加失败测试**

```python
def interface_artifacts():
    return {
        "interface_ir": {
            "interfaces": [{
                "id": "IF-1",
                "operation_id": "IF-ORDER-API.createOrder",
                "method": "POST",
                "path": "/orders",
                "parameters": [
                    {"name": "amount", "in": "body", "required": True,
                     "schema": {"type": "number", "minimum": 0.01, "maximum": 100000}},
                ],
                "responses": ["200", "400", "500"],
                "response_details": {
                    "200": {"description": "ok"},
                    "400": {"description": "bad request"},
                    "500": {"description": "server error"},
                },
                "source_refs": SOURCE,
            }],
        },
        "requirement_ir": {"requirements": [{
            "id": "REQ-IF", "title": "create order", "description": "d",
            "type": "functional", "priority": "P0",
            "acceptance_criteria": ["ok"], "source_refs": SOURCE,
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active",
            "interfaces": [{"operation_id": "IF-ORDER-API.createOrder",
                            "method": "POST", "path": "/orders"}],
        }]},
    }


class DataInterfaceTest(unittest.TestCase):
    def test_interface_operation_and_status_codes(self):
        obligations = derive_obligations(interface_artifacts(), CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "interface"}
        self.assertTrue({"operation", "parameter_required", "status_2xx",
                         "status_4xx", "status_5xx"} <= items)

    def test_interface_missing_response_produces_pending(self):
        artifacts = interface_artifacts()
        artifacts["interface_ir"]["interfaces"][0]["responses"].remove("400")
        artifacts["interface_ir"]["interfaces"][0]["response_details"].pop("400")
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(
            o["family"] == "interface" and o["status"] == "pending"
            for o in obligations
        ))

    def test_data_crud_and_constraints(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DATA", "type": "data_relation",
                "description": "order entity",
                "entities": [{
                    "name": "order",
                    "fields": ["id", "amount"],
                    "constraints": [
                        {"type": "unique", "field": "order_no"},
                        {"type": "required", "field": "amount"},
                    ],
                }],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-DATA", "title": "order data", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "data_constraints": [{
                    "id": "DC-1", "entity": "order", "field": "order_no",
                    "constraint": "unique",
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "data"}
        self.assertTrue({"create", "read", "update", "delete",
                         "unique", "required"} <= items)
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: 新增 3 个测试失败。

- [ ] **Step 3: 扩展目录与生成器**

- `data`：CRUD、REQUIRED、UNIQUE、REFERENTIAL、CONSISTENCY、IDEMPOTENCY、TRANSACTION、ROLLBACK、MIGRATION、RETENTION、SOFT-DELETE、AUDIT；`applies_when: has_data_entity`。
- `interface`：OP、PARAM-REQUIRED、PARAM-OPTIONAL、ENUM、FORMAT、BOUNDARY、BODY、STATUS-2XX、STATUS-4XX、STATUS-5XX、ERROR-BODY、AUTHN、AUTHZ、CONTENT-TYPE、IDEMPOTENCY、PAGINATION、SORT-FILTER、VERSION、RATE-LIMIT；`applies_when: has_interface_operation`。

生成器：

- `data`：每个 entity 4 条 CRUD；每个 constraint 一条；有 mutation 操作时生成 idempotency/transaction/rollback；有 migration/retention 信号时生成对应义务。
- `interface`：遍历 `interface_ir.interfaces`，每个 interface 一条 `operation`；required/optional 参数各一条；enum/format/boundary 按 `parameters[].schema` 生成；2xx/4xx/5xx 按 `responses[]` 与 `response_details` 生成；缺 4xx/5xx → `pending`；有 auth/分页/幂等/版本/限流声明时生成对应义务；缺声明但谓词适用 → `pending`。
- 所有 `required_evidence` 来自 catalog，不得临时拼字段名。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: PASS（11 tests）。

- [ ] **Step 5: 提交**

```bash
git add coverage/catalog.yaml tools/atd/coverage.py tools/atd/tests/test_coverage_generator.py
git commit -m "feat: generate data and interface obligations"
```

---

### Task 5: quality/security/time/i18n 与 L4 参数模型

**Files:**
- Modify: `coverage/catalog.yaml`
- Modify: `tools/atd/coverage.py`
- Modify: `tools/atd/tests/test_coverage_generator.py`

**Interfaces:**
- Consumes: 前四个任务的生成框架。
- Produces:
  - 新增 family `quality`、`security`、`time`、`i18n`
  - `extract_parameters(artifacts: dict) -> dict`
  - `generate_tuples(parameters: dict, strength: int = 2) -> list[dict]`
  - `covered_tuples(cases: list[dict], tuples: list[dict]) -> set[int]`

- [ ] **Step 1: 追加失败测试**

```python
class QualityTimeI18nTest(unittest.TestCase):
    def test_performance_without_threshold_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-PERF", "title": "fast", "description": "respond quickly",
                "type": "nonfunctional", "priority": "P1",
                "acceptance_criteria": ["fast"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        perf = [o for o in obligations if o["family"] == "quality"]
        self.assertTrue(any(o["status"] == "pending" for o in perf))

    def test_timezone_missing_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-TIME", "title": "expiry", "description": "expires",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["expires"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "temporal_fields": [{"field": "expire_at", "format": "ISO-8601",
                                     "timezone": "unknown"}],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(
            o["family"] == "time" and o["status"] == "pending"
            for o in obligations
        ))

    def test_parameter_model_generates_pairwise_tuples(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-PARAMS", "type": "parameter_model",
                "description": "checkout",
                "parameters": [
                    {"name": "channel", "levels": ["web", "app", "api"]},
                    {"name": "currency", "levels": ["CNY", "USD"]},
                    {"name": "vip", "levels": [True, False]},
                ],
                "constraints": [],
                "strength": 2,
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-PARAM", "title": "checkout", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        tuple_obligations = [o for o in obligations if o["family"] == "data"
                             and o["coverage_item"].startswith("tuple:")]
        self.assertGreater(len(tuple_obligations), 0)
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: 新增 3 个测试失败。

- [ ] **Step 3: 扩展目录与生成器**

- `quality`：PERF、RELIABILITY、COMPATIBILITY、INTERACTION、MAINTAINABILITY、FLEXIBILITY、SAFETY、OBSERVABILITY；`applies_when: has_nonfunctional`。缺阈值/矩阵/信号 → `pending`。
- `security`：AUTHN、AUTHZ、SESSION、INPUT、BUSINESS-LOGIC、ERROR-LEAK、CRYPTO、CLIENT；`applies_when: has_security`。只覆盖声明了安全要求的范围；缺声明 → `pending`。
- `time`：TZ、DST、LEAP、MONTH-END、EXPIRY、SCHEDULE、CLOCK-SKEW；`applies_when: has_temporal_field`。`timezone=unknown` → TZ/DST `pending`。
- `i18n`：UNICODE、RTL、LOCALE-FORMAT、CURRENCY、TEXT-LENGTH、COLLATION；`applies_when: has_locale_field`。
- L4：在 `data` family 增加 `PARAM` 维度（`applies_when: has_parameter_model`）；`extract_parameters` 从 `parameter_model`、Interface IR 参数与 requirement 结构化输入合并；`generate_tuples` 对 2 因子全组合、≥3 因子 pairwise；每个元组生成 `family=data`、`coverage_item=tuple:<index>` 的义务；缺 `parameter_model` 但有 ≥3 因子 → `pending` `PARAM-MODEL-MISSING`。
- `covered_tuples` 只在 case `test_data` 精确绑定所有因子 level 时计入。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_generator -v`
Expected: PASS（14 tests）。

- [ ] **Step 5: 提交**

```bash
git add coverage/catalog.yaml tools/atd/coverage.py tools/atd/tests/test_coverage_generator.py
git commit -m "feat: generate quality, security, time, i18n and combinatorial obligations"
```

---

### Task 6: 台账 schema、reconcile 与覆盖指标

**Files:**
- Create: `schemas/coverage-obligation-ir.schema.json`
- Modify: `tools/atd/coverage.py`
- Create: `tools/atd/tests/test_coverage_ledger.py`

**Interfaces:**
- Consumes: Task 2–5 的 `derive_obligations`。
- Produces:
  - `build_ledger(obligations: list[dict], artifacts: dict, *, catalog_version: str, generated_at: str = "1970-01-01T00:00:00Z") -> dict`
  - `reconcile(ledger: dict, points: list[dict], cases: list[dict], dispositions: list[dict], waivers: list[dict], *, source_hashes: dict | None = None) -> dict`
  - `coverage_metrics(ledger: dict) -> dict`
  - `load_coverage_context(artifacts: dict) -> dict`
  - ledger payload 必填：`catalog_version`、`generator_version`、`obligations`、`summary`、`gaps`、`exclusions`、`source_artifact_hashes`

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path

from tools.atd.coverage import (
    build_ledger, coverage_metrics, load_catalog, reconcile,
)
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
SCHEMAS = ROOT / "schemas"
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")


def obligation(status="uncovered", item="min"):
    return {
        "obligation_id": "COB-BOUNDARY-000000000000",
        "origin": "catalog", "family": "boundary", "dimension_id": "BVA",
        "coverage_item": item, "technique": "boundary-value",
        "target": {"type": "requirement", "id": "REQ-1", "field": "amount"},
        "risk_level": "HIGH",
        "required_evidence": [
            {"field": "boundary_field", "match": "equals"},
            {"field": "boundary_value", "match": "equals"},
            {"field": "expected_outcome", "match": "non_empty"},
        ],
        "expected_values": {"boundary_field": "amount", "boundary_value": 200},
        "source_refs": [{"document": "PRD-1"}],
        "status": status, "covered_by": {"test_point_ids": [], "test_case_ids": []},
        "disposition": None,
    }


class CoverageLedgerTest(unittest.TestCase):
    def test_ledger_schema_and_summary(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        errors = validate_artifact(
            {**ledger, "artifact_id": "COB-IR-1", "artifact_type": "coverage_obligation_ir",
             "schema_version": "1.0", "project_id": "P1", "task_id": "T1",
             "source_refs": [{"document": "catalog"}],
             "created_by": "test", "created_at": "2026-12-04T10:00:00Z",
             "version": 1, "content_hash": "sha256:" + "a" * 64,
             "status": "draft", "quality_status": "pending"},
            SCHEMAS / "coverage-obligation-ir.schema.json", SCHEMAS,
        )
        self.assertEqual(errors, [])
        self.assertEqual(ledger["summary"]["covered"], 0)
        self.assertEqual(ledger["summary"]["uncovered"], 1)

    def test_point_covered_then_covered(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        points = [{
            "id": "TP-1", "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
            "coverage_evidence": [{
                "obligation_id": "COB-BOUNDARY-000000000000",
                "boundary_field": "amount", "boundary_value": 200,
                "expected_outcome": "accepted",
            }],
        }]
        ledger = reconcile(ledger, points, [], [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "point_covered")
        cases = [{
            "case_id": "TC-1",
            "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
            "coverage_evidence": points[0]["coverage_evidence"],
            "expected_results": ["accepted"],
        }]
        ledger = reconcile(ledger, points, cases, [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "covered")
        self.assertEqual(ledger["summary"]["covered"], 1)

    def test_missing_evidence_is_uncovered(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        points = [{"id": "TP-1",
                   "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
                   "coverage_evidence": []}]
        ledger = reconcile(ledger, points, [], [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "uncovered")

    def test_dispositions_and_metrics(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        dispositions = [{
            "obligation_id": "COB-BOUNDARY-000000000000",
            "requested_disposition": "not_applicable",
            "rationale": "no amount",
        }]
        waivers = [{
            "obligation_id": "COB-BOUNDARY-000000000000",
            "risk_level": "HIGH", "expires_at": "2099-01-01T00:00:00Z",
            "approved_by": ["qa-lead"],
        }]
        # HIGH N/A without a verified waiver stays not_applicable_proposed
        ledger = reconcile(ledger, [], [], dispositions, [])
        self.assertEqual(
            ledger["obligations"][0]["status"], "not_applicable_proposed"
        )
        ledger = reconcile(ledger, [], [], dispositions, waivers)
        self.assertEqual(ledger["obligations"][0]["status"], "waived")

    def test_stale_after_source_change(self):
        ledger = build_ledger([obligation(status="covered")], {}, catalog_version="1.0.0")
        ledger["source_artifact_hashes"] = {"requirement_ir": "sha256:old"}
        ledger = reconcile(
            ledger, [], [], [], [],
            source_hashes={"requirement_ir": "sha256:new"},
        )
        self.assertEqual(ledger["obligations"][0]["status"], "stale")
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_ledger -v`
Expected: FAIL，`build_ledger` 未定义或 schema 缺失。

- [ ] **Step 3: 实现台账与 schema**

`coverage-obligation-ir.schema.json` 继承 `artifact-envelope.schema.json`，要求 `obligations`、`summary`、`gaps`、`exclusions`、`catalog_version`、`generator_version`、`source_artifact_hashes`。obligation 的 `status` 枚举：`uncovered`、`point_covered`、`covered`、`not_applicable_proposed`、`not_applicable`、`pending`、`waived`、`stale`。obligation 必须包含 `expected_values`（当 `required_evidence` 含 `equals`/`enum` 时）。

`verify_evidence(obligation, evidence)` 的匹配规则：

- `equals`：`evidence[field] == obligation["expected_values"][field]`；
- `enum`：`evidence[field] in obligation["expected_values"][field]`；
- `present`/`non_empty`：字段存在且非空；
- `regex`：`re.fullmatch(pattern, str(evidence[field]))`；
- 缺 `expected_values` 或字段缺失 → 返回不匹配。

`reconcile` 算法：

1. 建立 obligation_id → point 证据 / case 证据索引。
2. 对每条义务：
   - 有 case 证据且 `verify_evidence` 通过 → `covered`；
   - 仅有 point 证据且通过 → `point_covered`；
   - 有 N/A 提议：LOW/MEDIUM 且 reviewer 确认 → `not_applicable`；否则 `not_applicable_proposed`；HIGH/CRITICAL 且有已验证 waiver → `waived`；
   - 有 pending 提议 → `pending`；
   - 否则 `uncovered`。
3. 已有 `covered` 但来源 hash 变化 → `stale`（由调用方传入 `source_hashes` 并与 `source_artifact_hashes` 比较）。
4. 生成 `summary` 与 `gaps`。

`waivers` 参数只接受已经通过 `waiver.verify_waiver` 的条目；`reconcile` 不做密码学验证，只按有效 waiver 列表处理。G4/规则层负责验签。

`coverage_metrics` 返回：

```python
{
  "obligation_total": ..., "obligation_disposition_completeness": ...,
  "point_obligation_coverage": ..., "obligation_evidence_coverage": ...,
  "tuple_coverage": ..., "risk_coverage_weighted": ...,
  "by_family": {...}, "by_risk_tier": {...}, "stale": ...,
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_ledger -v`
Expected: PASS（5 tests）。

- [ ] **Step 5: 提交**

```bash
git add schemas/coverage-obligation-ir.schema.json tools/atd/coverage.py tools/atd/tests/test_coverage_ledger.py
git commit -m "feat: add coverage obligation ledger and metrics"
```

---

### Task 7: v2 产物 schema 与新增产物 schema

**Files:**
- Modify: `schemas/test-point-ir.schema.json`
- Modify: `schemas/test-case-ir.schema.json`
- Modify: `schemas/risk-ir.schema.json`
- Create: `schemas/coverage-disposition-ir.schema.json`
- Create: `schemas/coverage-waiver.schema.json`
- Create: `schemas/review-obligations.schema.json`
- Modify: `tools/atd/validate.py:12-34`
- Create: `tools/atd/tests/test_coverage_schemas.py`

**Interfaces:**
- Consumes: 无。
- Produces: schema 名称注册：
  - `coverage_obligation_ir` → `coverage-obligation-ir.schema.json`
  - `coverage_disposition_ir` → `coverage-disposition-ir.schema.json`
  - `coverage_waiver` → `coverage-waiver.schema.json`
  - `review_obligations` → `review-obligations.schema.json`

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "a" * 64


def envelope(artifact_type, schema_version="2.0"):
    return {
        "artifact_id": "X-1", "artifact_type": artifact_type,
        "schema_version": schema_version, "project_id": "P1", "task_id": "T1",
        "source_refs": [{"document": "PRD-1"}], "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z", "version": 1,
        "content_hash": HASH, "status": "draft", "quality_status": "pending",
    }


class CoverageSchemaTest(unittest.TestCase):
    def test_v2_case_requires_iso_fields(self):
        data = {**envelope("test_case_ir"), "test_cases": [{
            "case_id": "TC-1", "title": "t", "module": "m", "priority": "P0",
            "test_type": "functional", "design_method": "boundary-value",
            "preconditions": ["p"], "test_data": [{"amount": 1}],
            "steps": ["s"], "expected_results": ["e"],
            "requirement_ids": ["REQ-1"], "test_point_ids": ["TP-1"],
            "source_refs": [{"document": "PRD-1"}], "version": 1,
            "change_status": "NEW", "status": "draft",
        }]}
        errors = validate_artifact(
            data, SCHEMAS / "test-case-ir.schema.json", SCHEMAS
        )
        self.assertTrue(any("objective" in e for e in errors))

    def test_v1_case_remains_valid(self):
        data = {**envelope("test_case_ir", "1.0"), "test_cases": [{
            "case_id": "TC-1", "title": "t", "module": "m", "priority": "P0",
            "test_type": "functional", "design_method": "boundary-value",
            "preconditions": ["p"], "test_data": [{"amount": 1}],
            "steps": ["s"], "expected_results": ["e"],
            "requirement_ids": ["REQ-1"], "test_point_ids": ["TP-1"],
            "source_refs": [{"document": "PRD-1"}], "version": 1,
            "change_status": "NEW", "status": "draft",
        }]}
        self.assertEqual(
            validate_artifact(data, SCHEMAS / "test-case-ir.schema.json", SCHEMAS),
            [],
        )

    def test_disposition_and_review_obligations_schemas(self):
        disposition = {**envelope("coverage_disposition_ir", "1.0"),
                       "dispositions": [{
                           "obligation_id": "COB-1",
                           "requested_disposition": "pending",
                           "rationale": "missing timeout",
                           "question": "what timeout?",
                       }]}
        self.assertEqual(validate_artifact(
            disposition, SCHEMAS / "coverage-disposition-ir.schema.json", SCHEMAS
        ), [])
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_schemas -v`
Expected: FAIL，v2 schema 未要求新字段。

- [ ] **Step 3: 修改与新增 schema**

`test-case-ir` 用 `if schema_version == "2.0" then required` 对每个 case 要求：`objective`、`postconditions`、`environment`、`pass_fail_criteria`、`coverage_obligation_ids`、`coverage_evidence`、`quality_self_check`。`coverage_evidence` 为对象数组，每项必填 `obligation_id`。`test-point-ir` v2 要求 `coverage_obligation_ids`、`coverage_evidence`。`risk-ir` v2 要求每条风险有 `obligation_ids`。

新增 schema 的必填字段：

- disposition：`obligation_id`、`requested_disposition`（`not_applicable|pending`）、`rationale`；pending 还要求 `question`。
- waiver：见 spec §6.3.1；`approved_by` 数组，`compensating_verification` ≥1，`ledger_digest`、`signature`。
- review-obligations：`obligations[]`，每项 `obligation_id`、`family`、`coverage_item`、`target`、`required_evidence`、`source_refs`、`rationale`。

`validate.py` 的 `ARTIFACT_SCHEMAS` 注册 4 个新类型。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_schemas -v`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add schemas tools/atd/validate.py tools/atd/tests/test_coverage_schemas.py
git commit -m "feat: add v2 case/point schemas and coverage artifacts"
```

---

### Task 8: 规则引擎分发表 + QA-COV 规则

**Files:**
- Modify: `tools/atd/rules.py`
- Create: `rules/global/QA-COV-101.yaml` 至 `QA-COV-116.yaml`
- Create: `tools/atd/tests/test_coverage_rules.py`

**Interfaces:**
- Consumes: Task 6 的 ledger schema、Task 7 的产物字段。
- Produces:
  - `VALIDATORS: dict[str, Callable[[dict, dict], list[str]]]`
  - `check_rule_compliance` 使用分发表；未知 validation 返回错误。
  - 规则可选字段：`risk_tiers`、`schema_versions`、`severity`、`applies_when`。

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path

from tools.atd.rules import check_rule_compliance

ROOT = Path(__file__).resolve().parents[3]


def rule(rule_id, validations):
    return {"id": rule_id, "validation": validations, "type": "mandatory"}


class CoverageRulesTest(unittest.TestCase):
    def test_uncovered_obligation_blocks(self):
        errors = check_rule_compliance(
            rule("QA-COV-101", ["obligation_all_dispositioned"]),
            {"coverage_obligation_ir": {"obligations": [{
                "obligation_id": "COB-1", "status": "uncovered",
            }]}},
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    def test_covered_obligation_needs_matching_evidence(self):
        errors = check_rule_compliance(
            rule("QA-COV-102", ["covered_obligation_has_evidence"]),
            {
                "coverage_obligation_ir": {"obligations": [{
                    "obligation_id": "COB-1", "status": "covered",
                    "required_evidence": [{"field": "x", "match": "equals"}],
                }]},
                "test_case_ir": {"test_cases": [{
                    "case_id": "TC-1",
                    "coverage_obligation_ids": ["COB-1"],
                    "coverage_evidence": [{"obligation_id": "COB-1"}],
                }]},
            },
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    def test_unknown_validator_fails_closed(self):
        errors = check_rule_compliance(
            rule("QA-X", ["no_such_validator"]), {}
        )
        self.assertTrue(any("未知" in e for e in errors))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_rules -v`
Expected: FAIL，未知 validation 未报错或校验器不存在。

- [ ] **Step 3: 实现分发表与规则**

`rules.py` 增加：

```python
def _rows(artifacts, artifact_type, field): ...  # 复用现有
VALIDATORS = {
    "obligation_all_dispositioned": _validate_obligation_all_dispositioned,
    # ... 其余
}
def check_rule_compliance(rule: dict, artifacts: dict) -> list[str]:
    errors = []
    for name in rule.get("validation", []) or []:
        validator = VALIDATORS.get(name)
        if validator is None:
            errors.append(f"规则 {rule.get('id')}：未知 validation {name!r}")
            continue
        errors.extend(validator(rule, artifacts))
    return errors
```

实现并创建规则文件：`QA-COV-101` 至 `QA-COV-116`，语义与 spec §11.1 一致。每条规则带 `scope: global`、`type: mandatory`、`condition`、`instruction`、`validation`、`risk_tiers`、`schema_versions: ["2.0"]`、`enabled: true`。

**legacy 保护**：所有 `QA-COV-*` 校验器在 `coverage_obligation_ir` 缺失或 `test_case_ir.schema_version != "2.0"` 时返回空列表，不得让 v1 运行失败。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_rules -v`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/rules.py rules/global/QA-COV-*.yaml tools/atd/tests/test_coverage_rules.py
git commit -m "feat: add coverage obligation rule validators"
```

---

### Task 9: QA-CASE、QA-TRACE、QA-GOV 规则

**Files:**
- Modify: `tools/atd/rules.py`
- Create: `rules/global/QA-CASE-101.yaml` 至 `QA-CASE-112.yaml`
- Create: `rules/global/QA-TRACE-101.yaml` 至 `QA-TRACE-103.yaml`
- Create: `rules/global/QA-GOV-001.yaml` 至 `QA-GOV-009.yaml`
- Create: `tools/atd/tests/test_quality_rules.py`

**Interfaces:**
- Consumes: Task 8 的 `VALIDATORS` 分发表。
- Produces: 九项质量标准、可追溯性、治理规则。

- [ ] **Step 1: 写失败测试**

```python
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.rules import check_rule_compliance


def rule(rule_id, validations, **extra):
    return {"id": rule_id, "validation": validations, "type": "mandatory", **extra}


class QualityRulesTest(unittest.TestCase):
    def test_vague_term_without_value_blocks(self):
        errors = check_rule_compliance(
            rule("QA-CASE-103", ["precision_no_vague_terms"]),
            {"test_case_ir": {"test_cases": [{
                "case_id": "TC-1",
                "steps": ["输入合适的金额"],
                "test_data": [{"note": "valid data"}],
            }]}},
        )
        self.assertTrue(any("TC-1" in e for e in errors))

    def test_iso_fields_required(self):
        errors = check_rule_compliance(
            rule("QA-CASE-101", ["iso29119_fields_present"]),
            {"test_case_ir": {"test_cases": [{"case_id": "TC-1"}]}},
        )
        self.assertGreaterEqual(len(errors), 1)

    def test_mandatory_rule_cannot_be_disabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "global").mkdir()
            (root / "global" / "QA-X.yaml").write_text(
                yaml.safe_dump({
                    "id": "QA-X", "name": "X", "scope": "global",
                    "type": "mandatory", "priority": 1,
                    "instruction": ["x"], "enabled": False,
                }),
                encoding="utf-8",
            )
            errors = check_rule_compliance(
                rule("QA-GOV-001", ["mandatory_rule_not_disabled"],
                     rules_root=str(root)),
                {},
            )
            self.assertTrue(errors)

    def test_critical_waiver_needs_two_approvers(self):
        errors = check_rule_compliance(
            rule("QA-GOV-006", ["critical_waiver_two_approvers"]),
            {"coverage_waiver": {"waivers": [{
                "obligation_id": "COB-1", "risk_level": "CRITICAL",
                "approved_by": ["a"],
            }]}},
        )
        self.assertTrue(any("COB-1" in e for e in errors))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_quality_rules -v`
Expected: 新增测试失败。

- [ ] **Step 3: 实现校验器与规则文件**

实现 spec §11.1 中的 `iso29119_fields_present`、`objective_traceable`、`precision_no_vague_terms`、`expected_results_verifiable`、`test_data_specific`、`preconditions_sufficient`、`environment_present`、`postconditions_present`、`pass_fail_criteria_present`、`case_intent_unique`、`case_conciseness`、`nine_criteria_self_check`、`obligation_traceability`、`risk_traceability`、`coverage_evidence_source_refs`、`mandatory_rule_not_disabled`、`waiver_signature_valid`、`schema_version_profile`、`waiver_requires_residual_owner`、`waiver_requires_compensating_verification`、`critical_waiver_two_approvers`、`waiver_not_expired`、`waiver_digest_matches`、`waiver_separation_of_duties`。

关键实现：

- `precision_no_vague_terms`：扫描 `steps`、`test_data`、`expected_results`；命中禁用词时，若同一字符串没有数字/引号/具体值引用，则报错。
- `case_intent_unique`：调用 `coverage.compute_intent_hash`；同 hash 报错；近似重复只返回 warning（规则返回错误会阻塞，因此近似重复单独用 `severity: warning` 或只在评审报告里）。
- `mandatory_rule_not_disabled`：扫描 `rules` 目录中 `type: mandatory` 且 `enabled: false` 的文件；存在即报错。
- waiver 校验器复用 `tools/atd/waiver.py` 的 `verify_waiver`（Task 12 实现前先写最小验证：字段存在、批准人数、到期、digest 字符串存在）。

创建规则文件，字段与 spec 一致；`QA-CASE-111` 为 `default`，其余 mandatory。

**legacy 保护**：`QA-CASE-*`、`QA-TRACE-*`、`QA-GOV-*` 中依赖 v2 字段的校验器，在 `test_case_ir.schema_version != "2.0"` 或 `coverage_profile=legacy` 时跳过；只保留与 v1 兼容的 source_refs/expected_results 检查。`QA-GOV-001`（强制规则不可禁用）始终执行。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_quality_rules -v`
Expected: PASS（4 tests）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/rules.py rules/global/QA-CASE-*.yaml rules/global/QA-TRACE-*.yaml rules/global/QA-GOV-*.yaml tools/atd/tests/test_quality_rules.py
git commit -m "feat: add case quality, traceability and governance rules"
```

---

### Task 10: 门禁 G1–G5 接入台账

**Files:**
- Modify: `tools/atd/gate.py`
- Modify: `tools/atd/tests/test_gate.py`
- Create: `tools/atd/tests/test_coverage_gates.py`

**Interfaces:**
- Consumes: Task 6 的 `load_coverage_context`、`coverage_metrics`；Task 9 的规则。
- Produces: G1–G5 新增台账检查；legacy profile 跳过 v2 规则。

- [ ] **Step 1: 写失败测试**

```python
import unittest
from tools.atd.gate import check_gate


def artifacts(obligation_status="uncovered", case_evidence=True, waiver=None):
    ledger = {"obligations": [{
        "obligation_id": "COB-1", "family": "boundary",
        "coverage_item": "min", "risk_level": "CRITICAL",
        "status": obligation_status,
        "required_evidence": [{"field": "boundary_value", "match": "equals"}],
        "expected_values": {"boundary_value": 200},
        "covered_by": {"test_point_ids": ["TP-1"], "test_case_ids": ["TC-1"]},
    }], "summary": {}, "gaps": []}
    case = {
        "case_id": "TC-1", "objective": "o",
        "coverage_obligation_ids": ["COB-1"],
        "coverage_evidence": (
            [{"obligation_id": "COB-1", "boundary_value": 200}]
            if case_evidence else []
        ),
        "expected_results": ["ok"], "preconditions": ["p"],
        "test_data": [{"amount": 200}], "steps": ["s"],
        "requirement_ids": ["REQ-1"], "test_point_ids": ["TP-1"],
        "source_refs": [{"document": "PRD-1"}],
        "postconditions": ["none"], "environment": ["test"],
        "pass_fail_criteria": ["accepted"], "quality_self_check": {},
        "version": 1, "change_status": "NEW", "status": "draft",
        "module": "order", "priority": "P0", "test_type": "boundary",
        "design_method": "boundary-value",
    }
    data = {
        "coverage_obligation_ir": ledger,
        "requirement_ir": {"requirements": [{"id": "REQ-1", "priority": "P0"}]},
        "test_point_ir": {"test_points": [{
            "id": "TP-1", "requirement_ids": ["REQ-1"],
            "coverage_obligation_ids": ["COB-1"],
            "coverage_evidence": [{"obligation_id": "COB-1",
                                   "boundary_value": 200}],
        }]},
        "test_case_ir": {"test_cases": [case]},
        "review_report": {
            "verdict": "pass", "review_status": "complete",
            "blockers": [], "score": 95, "coverage_review": {},
        },
    }
    if waiver:
        data["coverage_waiver"] = {"waivers": [waiver]}
    return data


class CoverageGateTest(unittest.TestCase):
    def test_g3_blocks_uncovered_obligation(self):
        result = check_gate("G3", artifacts("uncovered"))
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-1" in b for b in result["blockers"]))

    def test_g3_accepts_point_covered(self):
        result = check_gate("G3", artifacts("point_covered"))
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g4_blocks_covered_without_evidence(self):
        result = check_gate("G4", artifacts("covered", case_evidence=False))
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-1" in b for b in result["blockers"]))

    def test_g4_accepts_covered_with_evidence(self):
        result = check_gate("G4", artifacts("covered", case_evidence=True))
        self.assertEqual(result["status"], "pass", result["blockers"])
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_gates -v`
Expected: FAIL，G3/G4 尚未读取台账。

- [ ] **Step 3: 修改门禁**

- `_check_g3`：加载台账；每条 CRITICAL/HIGH 义务必须 `point_covered`/`pending`/`not_applicable_proposed`；`uncovered`/`stale` → blocker；`coverage_metrics` 的 `point_obligation_coverage` 达到矩阵最低值；测试点引用未知义务 ID → blocker。
- `_check_g4`：
  - 每条 `covered` 义务必须有 case 证据；用 `verify_evidence` 校验；缺证据 → blocker。
  - v2 case 的 ISO 字段、九项自检、义务证据必须齐全。
  - `not_applicable_proposed`：LOW/MEDIUM 需要评审员确认；HIGH/CRITICAL 需要 `coverage_waiver` 且 `verify_waiver` 通过。
  - `pending`：CRITICAL/HIGH blocker；MEDIUM/LOW warning + 残余风险。
  - `review_obligations` 中每条必须有处置；未处置 → blocker。
  - G4 评审报告的 `coverage_review` 段必须存在（若报告是 v2）。
- `_check_g5`：无 `uncovered`/`stale`；无过期 waiver；任何 CRITICAL waiver 需 `release_signoff`；台账 `content_hash` 与 summary 存在。
- legacy：`artifacts.get("test_case_ir", {}).get("schema_version") != "2.0"` 时跳过新增台账检查，保留现有检查。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_gates tools.atd.tests.test_gate -v`
Expected: PASS（新增 4 + 现有 4）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/gate.py tools/atd/tests/test_gate.py tools/atd/tests/test_coverage_gates.py
git commit -m "feat: enforce coverage obligations in G3-G5"
```

---

### Task 11: CLI、DAG、init_run 与文档渲染

**Files:**
- Modify: `tools/atd/cli.py`
- Modify: `orchestration/dag/first-design.yaml`
- Modify: `orchestration/dag/change.yaml`
- Modify: `tools/atd/init_run.py:10-11`
- Modify: `tools/atd/render.py`
- Create: `tools/atd/tests/test_coverage_cli.py`
- Modify: `tools/atd/tests/test_full_pipeline.py`（v2 fixture 可选）

**Interfaces:**
- Consumes: Task 6 的 `build_ledger`、`reconcile`；Task 2–5 的 `derive_obligations`。
- Produces:
  - CLI：`derive-obligations --run-dir [--catalog] [--out]`
  - CLI：`check-coverage --run-dir [--json]`
  - CLI：`review-obligations --run-dir --input`
  - DAG 节点：`A4.5 coverage-obligation-generation`、`A5.5 coverage-reconciliation`
  - `init_run.DEFAULT_PHASES` 增加 `A4.5`、`A5.5`
  - `render_document` 新增覆盖报告章节

- [ ] **Step 1: 写失败测试**

```python
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


class CoverageCliTest(unittest.TestCase):
    def test_dag_has_coverage_nodes(self):
        import yaml
        dag = yaml.safe_load(
            (ROOT / "orchestration/dag/first-design.yaml").read_text(encoding="utf-8")
        )
        ids = {node["id"] for node in dag["nodes"]}
        self.assertIn("A4.5", ids)
        self.assertIn("A5.5", ids)

    def test_render_contains_coverage_report(self):
        from tools.atd.render import render_document
        document = render_document({
            "coverage_obligation_ir": {
                "obligations": [], "summary": {
                    "total": 1, "covered": 1, "pending": 0,
                    "not_applicable": 0, "waived": 0, "uncovered": 0,
                },
                "gaps": [],
            },
        })
        self.assertIn("覆盖义务", document)

    def test_derive_obligations_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "run.json").write_text(json.dumps({
                "run_id": "R1", "project_id": "P1",
                "phases": {}, "artifacts": [], "gates": {},
            }), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(CLI), "derive-obligations",
                 "--run-dir", str(run)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((run / "artifacts/coverage-obligation-ir.json").exists())
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_cli -v`
Expected: FAIL，CLI/DAG 未更新。

- [ ] **Step 3: 实现 CLI、DAG 与渲染**

- `derive-obligations`：加载 run artifacts → `derive_obligations` → `build_ledger` → 写 `artifacts/coverage-obligation-ir.json`，打印 summary。
- `check-coverage`：加载 ledger/points/cases/dispositions/waivers → `reconcile` → 写回 ledger → 打印 metrics；有 `uncovered`/`stale` 返回 1。
- `review-obligations`：读取 `review-obligations.json`，合并进 ledger，写回；未处置的 reviewer 义务在 G4 阻塞。
- DAG：
  - A4.5：`name: coverage-obligation-generation`、`agent: tool-plane`、`depends_on: [A4]`、`outputs: [coverage-obligation-ir.json]`。
  - A5：`depends_on: [A4.5, A2]`。
  - A5.5：`name: coverage-reconciliation`、`agent: tool-plane`、`depends_on: [A5, A7]`、`outputs: [coverage-obligation-ir.json]`。
  - A8：`depends_on: [A6, A5.5]`。
  - `repair_loop.targets: [A5.5, A5, A6]`。
  - change.yaml：在 C3 后加 `C3.5 coverage-revalidation`，`depends_on: [C3]`；C5 依赖 C3.5。
- `init_run.DEFAULT_PHASES` 增加 `A4.5`、`A5.5`；CHANGE_PHASES 增加 `C3.5`。
- `render_document`：新增 `## 覆盖义务` 章节，包含 L1–L4 数字、按 family/risk 的 summary、gaps、waivers。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_cli -v`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/cli.py tools/atd/init_run.py tools/atd/render.py orchestration/dag tools/atd/tests/test_coverage_cli.py
git commit -m "feat: add coverage CLI, DAG nodes and report section"
```

---

### Task 12: Waiver 模块与 approve-waiver

**Files:**
- Create: `tools/atd/waiver.py`
- Modify: `tools/atd/cli.py`
- Create: `tools/atd/tests/test_waiver.py`

**Interfaces:**
- Consumes: Task 6 的 ledger digest；`lifecycle.LEDGER_KEY_ENV`。
- Produces:
  - `waiver_digest(ledger: dict) -> str`
  - `create_waiver(request: dict, ledger: dict, *, key: str, now: str | None = None) -> dict`
  - `verify_waiver(waiver: dict, ledger: dict, *, key: str | None = None, now: str | None = None) -> list[str]`
  - CLI：`approve-waiver --run-dir --input <json> --out <path>`

- [ ] **Step 1: 写失败测试**

```python
import unittest
from tools.atd.waiver import create_waiver, verify_waiver, waiver_digest


def ledger():
    return {"obligations": [{"obligation_id": "COB-1", "risk_level": "HIGH"}],
            "summary": {}, "gaps": []}


def request(**overrides):
    data = {
        "waiver_id": "WVR-1", "obligation_id": "COB-1", "risk_level": "HIGH",
        "reason_code": "environment_unavailable", "rationale": "no env",
        "residual_risk": "timeout unverified",
        "residual_risk_owner": "owner@example.com",
        "compensating_verification": [{
            "type": "contract_test", "description": "mapping",
            "evidence_ref": "TC-1",
        }],
        "remediation_plan": {"description": "add env", "target_date": "2027-01-01"},
        "approved_by": ["qa@example.com"],
        "approved_at": "2026-12-04T10:00:00Z",
        "expires_at": "2027-01-03T10:00:00Z",
    }
    data.update(overrides)
    return data


class WaiverTest(unittest.TestCase):
    def test_missing_residual_owner_is_rejected(self):
        with self.assertRaises(ValueError):
            create_waiver(request(residual_risk_owner=""), ledger(), key="k")

    def test_critical_requires_two_approvers_and_short_expiry(self):
        with self.assertRaises(ValueError):
            create_waiver(request(risk_level="CRITICAL"), ledger(), key="k")

    def test_signed_waiver_verifies(self):
        waiver = create_waiver(request(), ledger(), key="k")
        self.assertEqual(verify_waiver(waiver, ledger(), key="k"), [])

    def test_tampered_digest_fails(self):
        waiver = create_waiver(request(), ledger(), key="k")
        other = {"obligations": [{"obligation_id": "COB-2"}], "summary": {}}
        self.assertTrue(verify_waiver(waiver, other, key="k"))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_waiver -v`
Expected: FAIL，`tools.atd.waiver` 不存在。

- [ ] **Step 3: 实现 waiver 与 CLI**

`waiver.py`：

- `waiver_digest(ledger)`：对 `ledger["obligations"]` 的 `(obligation_id, status, risk_level)` 排序后哈希。
- `create_waiver`：校验 spec §6.3.1 全部字段；HIGH 至少 1 名批准人，CRITICAL 至少 2 名；职责分离；有效期上限（CRITICAL 14 天、HIGH 30 天、MEDIUM/LOW 90 天）；计算 `ledger_digest`；用 `hmac.new(key, canonical_payload, "sha256")` 签名；返回 `signature: "hmac-sha256:<hex>"`。
- `verify_waiver`：检查字段、批准人数、职责分离、`expires_at`、`ledger_digest`、签名（需要调用方传 key；若未传，只校验非签名部分并返回“无法验签”错误）。
- CLI `approve-waiver`：要求环境变量 `ATD_LEDGER_KEY`；读取 `--input` JSON；加载 ledger；`create_waiver`；写 `coverage-waiver.json`。缺 key 返回 1，不写文件。
- 代理环境隔离：在 `packaging/claude-code/commands/*.md` 与 `skills/atd-pipeline/SKILL.md` 写明审批必须在独立进程运行；代码层在 CLI 里要求 key，不读取任何代理传入的 key。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_waiver -v`
Expected: PASS（4 tests）。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/waiver.py tools/atd/cli.py tools/atd/tests/test_waiver.py
git commit -m "feat: add signed human waiver approval"
```

---

### Task 13: 评审员独立性净化与义务合并

**Files:**
- Modify: `tools/atd/coverage.py`
- Modify: `tools/atd/cli.py`
- Modify: `tools/atd/tests/test_coverage_cli.py`
- Create: `tools/atd/tests/test_review_independence.py`

**Interfaces:**
- Consumes: Task 6 的 `merge_reviewer_obligations`。
- Produces:
  - `sanitize_review_input(run_dir: Path, output_dir: Path, catalog_path: Path) -> dict`
  - `merge_reviewer_obligations(ledger: dict, review_obligations: dict) -> dict`
  - `review-input/manifest.json`，包含 `files[{path,sha256}]`、`excluded[]`

- [ ] **Step 1: 写失败测试**

```python
import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.coverage import sanitize_review_input

ROOT = Path(__file__).resolve().parents[3]


class ReviewIndependenceTest(unittest.TestCase):
    def test_review_input_excludes_design_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            for name in (
                "requirement-ir.json", "business-rule-ir.json",
                "strategy-ir.json", "test-model-ir.json", "risk-ir.json",
                "test-point-ir.json", "test-case-ir.json",
                "coverage-obligation-ir.json",
            ):
                artifact_type = name.removesuffix(".json").replace("-", "_")
                (run / "artifacts" / name).write_text(
                    json.dumps({"artifact_type": artifact_type}),
                    encoding="utf-8",
                )
            out = Path(tmp) / "review-input"
            manifest = sanitize_review_input(
                run, out, ROOT / "coverage" / "catalog.yaml"
            )
            names = {Path(item["path"]).name for item in manifest["files"]}
            self.assertIn("requirement-ir.json", names)
            self.assertNotIn("test-point-ir.json", names)
            self.assertNotIn("test-case-ir.json", names)
            self.assertNotIn("coverage-obligation-ir.json", names)
            self.assertTrue((out / "manifest.json").exists())
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_review_independence -v`
Expected: FAIL，函数不存在。

- [ ] **Step 3: 实现净化与合并**

- 允许列表：`requirement_ir`、`business_rule_ir`、`document_ir`、`interface_ir`、`strategy_ir`、`test_model_ir`、`risk_ir`、`experience_context`；外加 `coverage/catalog.yaml`。
- 排除：`test_point_ir`、`test_case_ir`、`coverage_obligation_ir`、`coverage_disposition_ir`、`coverage_waiver`、`review_report`。
- 复制到 `review-input/artifacts/`，写 `manifest.json`（文件名、sha256、允许列表、排除列表）。
- `merge_reviewer_obligations`：对 `review_obligations["obligations"]` 每条生成 `origin: "reviewer"` 义务；若 ID 已存在则合并 `source_refs`，不覆盖 catalog 义务；新增义务状态 `uncovered`。
- CLI `review-obligations --run-dir --input`：读取 reviewer 输出，合并进 ledger，写回；同时 emit audit event `review_obligations_merged`。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_review_independence -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/coverage.py tools/atd/cli.py tools/atd/tests/test_review_independence.py
git commit -m "feat: enforce reviewer independence and merge reviewer obligations"
```

---

### Task 14: 技能重写与新增

**Files:**
- Modify: `skills/test-point-design/SKILL.md`
- Modify: `skills/test-case-standard/SKILL.md`
- Modify: `skills/coverage-analysis/SKILL.md`
- Modify: `skills/review-rubric/SKILL.md`
- Modify: `skills/test-strategy/SKILL.md`
- Modify: `skills/risk-analysis/SKILL.md`
- Create: `skills/coverage-obligation-derivation/SKILL.md`
- Create: `skills/test-design-checklist/SKILL.md`
- Create: `skills/omission-hunt/SKILL.md`
- Create: `skills/test-case-quality-review/SKILL.md`
- Modify: `skills/registry.yaml`
- Create: `tools/atd/tests/test_skill_assets.py`

**Interfaces:**
- Consumes: 无（内容资产）。
- Produces: 技能 frontmatter、registry 条目。

- [ ] **Step 1: 写失败测试**

```python
import unittest
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parents[3]


class SkillAssetsTest(unittest.TestCase):
    def test_new_skills_have_frontmatter(self):
        for name in (
            "coverage-obligation-derivation", "test-design-checklist",
            "omission-hunt", "test-case-quality-review",
        ):
            text = (ROOT / "skills" / name / "SKILL.md").read_text(encoding="utf-8")
            self.assertTrue(text.startswith("---"))
            self.assertIn(f"name: {name}", text)

    def test_registry_lists_new_skills(self):
        registry = yaml.safe_load(
            (ROOT / "skills" / "registry.yaml").read_text(encoding="utf-8")
        )
        ids = {skill["id"] for skill in registry["skills"]}
        for name in (
            "coverage-obligation-derivation", "test-design-checklist",
            "omission-hunt", "test-case-quality-review",
        ):
            self.assertIn(name, ids)

    def test_review_rubric_mentions_omission_hunt(self):
        text = (ROOT / "skills/review-rubric/SKILL.md").read_text(encoding="utf-8")
        self.assertIn("遗漏狩猎", text)
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_skill_assets -v`
Expected: FAIL，新技能不存在。

- [ ] **Step 3: 重写/新增技能**

按 spec §13.1：

- `test-point-design`：义务驱动流程、逐条证据、退出条件、反模式。
- `test-case-standard`：ISO 29119-3 字段、九项标准、自检、禁用词。
- `coverage-analysis`：L1–L4 公式、台账 summary、缺口报告。
- `review-rubric`：双推导、遗漏狩猎、九项标准、评分表、证据要求。
- `test-strategy`：coverage targets、risk tier、N/A/pending 政策。
- `risk-analysis`：风险→义务。
- 新增四个技能，内容包含可勾验清单与反例。
- `registry.yaml` 增加条目：`version: 2.0.0`、`category`、`applicable_phases`、`depends_on_rules`、`depends_on_methods`。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_skill_assets -v`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add skills tools/atd/tests/test_skill_assets.py
git commit -m "docs: add obligation-driven test design skills"
```

---

### Task 15: 提示词、Profile、atd-pipeline 与打包

**Files:**
- Modify: `runtime/prompts/requirement-analyzer.md`
- Modify: `runtime/prompts/test-strategist.md`
- Modify: `runtime/prompts/test-modeler.md`
- Modify: `runtime/prompts/test-point-designer.md`
- Modify: `runtime/prompts/module-case-designer.md`
- Modify: `runtime/prompts/risk-explorer.md`
- Modify: `runtime/prompts/independent-reviewer.md`
- Modify: `runtime/prompts/document-assembler.md`
- Modify: `runtime/profiles/test-point-designer.agent.yaml`
- Modify: `runtime/profiles/module-case-designer.agent.yaml`
- Modify: `runtime/profiles/independent-reviewer.agent.yaml`
- Modify: `skills/atd-pipeline/SKILL.md`
- Modify: `build.py:20-31`
- Modify: `README.md`
- Modify: `tools/atd/tests/test_build.py`
- Modify: `tools/atd/tests/test_content_assets.py`

**Interfaces:**
- Consumes: Task 14 的技能与 Task 11 的 CLI。
- Produces: 提示词引用新技能/台账；build 包含 `coverage/`。

- [ ] **Step 1: 写失败测试**

```python
# 在 test_build.py 增加
def test_build_includes_coverage_catalog(self):
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "dist"
        subprocess.run(
            [sys.executable, str(ROOT / "build.py"),
             "--target", "claude-code", "--out", str(out)],
            check=True, capture_output=True, text=True,
        )
        self.assertTrue((out / "claude-code" / "coverage" / "catalog.yaml").exists())

# 在 test_content_assets.py 增加
def test_test_point_profile_requires_obligation_skill(self):
    data = yaml.safe_load(
        (ROOT / "runtime/profiles/test-point-designer.agent.yaml").read_text(
            encoding="utf-8"
        )
    )
    self.assertIn(
        "coverage-obligation-derivation",
        data["agent"]["skills"]["required"],
    )
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_build tools.atd.tests.test_content_assets -v`
Expected: 新增测试失败。

- [ ] **Step 3: 更新提示词、profile、打包**

- 提示词加入“必读”新技能与台账路径；明确不得自报覆盖率、不得跳过义务。
- `test-point-designer` 的 `skills.required` 加 `coverage-obligation-derivation`、`test-design-checklist`；`context.include` 加 `coverage_obligation_ir`。
- `module-case-designer` 加 `test-case-quality-review`、`test-design-checklist`；`context.include` 加 `coverage_obligation_ir`、`coverage_disposition_ir`。
- `independent-reviewer` 加 `omission-hunt`、`test-case-quality-review`；`context.include` 改为 `review-input` 允许列表，不包含测试点/用例。
- `atd-pipeline` 加 `atd_derive_obligations`、`atd_check_coverage`、`atd_review_obligations`、`atd_approve_waiver`；写明豁免在独立进程。
- `build.py` 的 `COPY_DIRS` 加 `"coverage"`。
- README 增加 v2 覆盖义务/质量标准/豁免章节。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_build tools.atd.tests.test_content_assets -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add runtime/prompts runtime/profiles skills/atd-pipeline build.py README.md tools/atd/tests/test_build.py tools/atd/tests/test_content_assets.py
git commit -m "docs: wire coverage obligations into prompts, profiles and packaging"
```

---

### Task 16: 指标、阈值、黄金样本与一致性不变量

**Files:**
- Modify: `tools/atd/metrics.py`
- Modify: `tools/atd/evaluate.py`
- Modify: `evaluation/thresholds.json`
- Modify: `evaluation/golden-dataset/manifest.yaml`
- Modify: `conformance/expected/invariants.json`
- Create: `evaluation/golden-dataset/coverage-traps/`（5 个样本）
- Create: `tools/atd/tests/test_coverage_metrics.py`
- Modify: `tools/atd/tests/test_metrics.py`

**Interfaces:**
- Consumes: Task 6 的 `coverage_metrics`。
- Produces: 新指标、阈值、黄金样本、不变量。

- [ ] **Step 1: 写失败测试**

```python
import unittest
from tools.atd.metrics import compute_design_metrics

LEDGER = {
    "obligations": [
        {"obligation_id": "COB-1", "status": "covered", "risk_level": "CRITICAL"},
        {"obligation_id": "COB-2", "status": "pending", "risk_level": "HIGH"},
    ],
    "summary": {},
}


class CoverageMetricsTest(unittest.TestCase):
    def test_obligation_metrics_are_added(self):
        metrics = compute_design_metrics(
            {"coverage_obligation_ir": LEDGER},
            {"coverage": {"requirements": {"total": 0, "covered": 0},
                          "test_points": {"total": 0, "covered": 0},
                          "test_cases": {"total": 0}},
             "orphans": {"business_rules": [], "test_points": [], "test_cases": []},
             "nodes": []},
        )
        self.assertEqual(metrics["obligation_total"], 2)
        self.assertEqual(metrics["obligation_disposition_completeness"], 0.5)
        self.assertEqual(metrics["obligation_evidence_coverage"], 0.5)
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_metrics -v`
Expected: FAIL，指标不存在。

- [ ] **Step 3: 实现指标与阈值**

`metrics.py` 合并 `coverage.coverage_metrics` 结果：`obligation_total`、`obligation_disposition_completeness`、`point_obligation_coverage`、`obligation_evidence_coverage`、`tuple_coverage`、`obligation_coverage_by_family`、`obligation_coverage_by_risk_tier`、`risk_coverage_weighted`、`stale_obligations`、`waiver_count_by_risk`、`waiver_age_days_max`、`waivers_expiring_within_30d`。

`evaluate.py` 的 `_CHECKS` 增加：

```python
("obligation_disposition_completeness", "obligation_disposition_completeness_min", "min"),
("obligation_evidence_coverage", "obligation_evidence_coverage_min", "min"),
("critical_obligation_evidence_coverage", "critical_obligation_evidence_coverage_min", "min"),
("risk_coverage_weighted", "risk_coverage_min", "min"),
("case_quality_machine_checks_pass_rate", "case_quality_machine_checks_min", "min"),
```

`thresholds.json` 增加默认值（spec §10）。黄金样本新增 5 个遗漏陷阱：状态非法迁移、权限他人资源、时间 DST、接口 400/500、评审员跨模块义务。每个样本带 `coverage_expectations`。

`conformance/expected/invariants.json` 增加 `coverage` 段：无 uncovered/stale 的 CRITICAL/HIGH、无 covered 无证据、无 HIGH/CRITICAL N/A 无 waiver、summary 计数一致。

- [ ] **Step 4: 运行测试确认通过**

Run: `python3 -m unittest tools.atd.tests.test_coverage_metrics tools.atd.tests.test_metrics -v`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/metrics.py tools/atd/evaluate.py evaluation conformance tools/atd/tests/test_coverage_metrics.py tools/atd/tests/test_metrics.py
git commit -m "feat: add obligation metrics, thresholds and golden traps"
```

---

### Task 17: 迁移、legacy profile、README 与端到端验收

**Files:**
- Modify: `tools/atd/migrate.py`
- Modify: `tools/atd/init_run.py`
- Modify: `conformance/run_conformance.py`
- Modify: `evaluation/run_golden_eval.py`
- Create: `tools/atd/tests/test_coverage_migration.py`
- Modify: `README.md`

**Interfaces:**
- Consumes: 前 16 个任务。
- Produces: `coverage_profile` 字段；legacy 跳过；迁移命令。

- [ ] **Step 1: 写失败测试**

```python
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from tools.atd.migrate import migrate_coverage_profile


class CoverageMigrationTest(unittest.TestCase):
    def test_migrate_marks_legacy_and_generates_pending(self):
        with TemporaryDirectory() as tmp:
            run = Path(tmp)
            (run / "artifacts").mkdir()
            (run / "run.json").write_text(json.dumps({
                "run_id": "R1", "project_id": "P1", "dag": "first-design",
                "phases": {}, "artifacts": [], "gates": {},
            }), encoding="utf-8")
            (run / "artifacts" / "requirement-ir.json").write_text(json.dumps({
                "artifact_type": "requirement_ir",
                "schema_version": "1.0",
                "requirements": [{"id": "REQ-1", "status": "active",
                                  "boundaries": [{"field": "amount"}]}],
            }), encoding="utf-8")
            result = migrate_coverage_profile(run, apply=True)
            self.assertEqual(result["status"], "pass")
            run_data = json.loads((run / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(run_data["coverage_profile"], "obligation-v1")
            ledger = json.loads(
                (run / "artifacts" / "coverage-obligation-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertTrue(any(
                o["status"] == "pending" for o in ledger["obligations"]
            ))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -m unittest tools.atd.tests.test_coverage_migration -v`
Expected: FAIL，函数不存在。

- [ ] **Step 3: 实现迁移与 legacy**

- `init_run` 写 `coverage_profile: "obligation-v1"`。
- `migrate.py` 增加 `migrate_coverage_profile(run_dir, apply=False)`：dry-run 报告；apply 时设置 `coverage_profile`，对可解析的结构化事实生成台账，对不可解析的生成 `pending_info`；不伪造覆盖；`deprecated` 写 `exclusions[]`。
- 门禁按 `run.json.coverage_profile` 或 `test_case_ir.schema_version` 决定是否执行 v2 规则；legacy 保留现有检查。
- `conformance/run_conformance.py` 读取台账并执行新增不变量（若存在）。
- `run_golden_eval.py` 对 v2 运行要求 `coverage_obligation_ir` 存在。
- README 增加迁移命令与 legacy 说明。

- [ ] **Step 4: 运行全部测试与黄金评估**

Run:
```bash
python3 -m unittest discover -s tools/atd/tests -t . -v
python3 evaluation/run_golden.py
python3 evaluation/run_golden_eval.py --runs-root evaluation/golden-dataset/reference --sample ORD-001
python3 build.py --target all --out dist
```
Expected: 全部 PASS；build 产出包含 `coverage/catalog.yaml`。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/migrate.py tools/atd/init_run.py conformance evaluation README.md tools/atd/tests/test_coverage_migration.py
git commit -m "feat: migrate runs to coverage obligations and document v2"
```

---

## Self-Review

**1. Spec coverage**

| Spec 章节 | 对应任务 |
|---|---|
| §6 核心概念/公式/风险分层 | Task 2/3/4/5/6 |
| §7 架构/新产物/工具组件/代理职责 | Task 6/7/11/12/13 |
| §8 覆盖项目录/结构化形状/L4 | Task 1–5 |
| §9 用例质量标准/证据匹配/意图唯一 | Task 7/9 |
| §10 风险分层出闸矩阵 | Task 10 |
| §11 规则目录/引擎扩展 | Task 8/9 |
| §12 门禁 G1–G5 | Task 10 |
| §13 技能/提示词 | Task 14/15 |
| §14 评估/黄金语料 | Task 16 |
| §15 兼容与迁移 | Task 17 |
| §16 验收标准 | Task 17 + 各任务测试 |
| §17 决议 | Task 2/6/10/12/13/16/17 |
| §18 示例 | Task 1/6/7/12 |

**2. Step scan**

- 每个测试步骤包含测试名与断言；每个实现步骤给签名与关键算法，不写完整函数体。
- 未出现“TBD”“handle edge cases”“add appropriate validation”等空步骤。
- 任务按依赖排序；每个任务结束都有独立测试命令与提交。

**3. Type consistency**

- `obligation_id`、`coverage_obligation_ids`、`coverage_evidence`、`coverage_obligation_ir`、`coverage_disposition_ir`、`coverage_waiver`、`review_obligations` 在 schema、规则、门禁、测试中同名。
- `point_covered` / `covered` / `not_applicable_proposed` / `not_applicable` / `pending` / `waived` / `uncovered` / `stale` 在 Task 6/10/16 中一致。
- `load_catalog`、`derive_obligations`、`build_ledger`、`reconcile`、`coverage_metrics`、`sanitize_review_input`、`create_waiver`、`verify_waiver` 签名在调用任务中一致。

**4. Review Focus**

- 结构化形状缺失 → Task 2/3/4/5 的 `pending_info` 测试。
- 来源变更 stale → Task 6 的 `test_stale_after_source_change`；Task 17 迁移测试。
- 代理自证 → Task 8 `covered_obligation_has_evidence`；Task 9 `precision_no_vague_terms`；Task 12 `test_tampered_digest_fails`。
- 评审员独立性 → Task 13 `test_review_input_excludes_design_outputs`。
- legacy 兼容 → Task 10 legacy 跳过分支；Task 17 `test_migrate_marks_legacy_and_generates_pending`。

**5. Proportion**

计划以接口、测试名、断言和关键算法为主，未转录完整实现；每个任务约 30–60 行。相对 spec（约 1160 行）保持在可执行、可评审的比例。

## Execution Handoff

计划已保存到 `docs/superpowers/plans/2026-12-04-test-coverage-quality-obligation.md`。请评审计划；确认后选择执行方式：

1. **Subagent-driven**：每个任务由新 subagent 实现，独立 reviewer 逐任务检查，最后整分支评审；最严格，成本最高。
2. **Native**：我在本会话按计划逐任务实现，最后用一个独立 reviewer 做整分支评审；最快、最省。

建议 **Subagent-driven**：任务之间有稳定 ID、schema、台账状态机等强接口依赖，逐任务独立评审能最早发现接口漂移；且这次改动会进入门禁与豁免路径，错误代价高。
