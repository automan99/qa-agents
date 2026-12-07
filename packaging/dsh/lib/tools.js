/**
 * ATD 工具平面的工具规格。
 *
 * 这里只有纯数据和 argv 构建器，因此无需 DSH 运行时即可导入和测试。
 * 插件入口会用 defineTool() 包装每个规格。
 */

function lines(value) {
  return String(value || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function commas(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function pushOptional(argv, flag, value) {
  if (value !== undefined && value !== null && value !== '') argv.push(flag, String(value))
}

export const TOOL_SPECS = [
  {
    name: 'atd_init_run',
    description:
      '创建一个 ATD 运行目录。docs 是用换行分隔的绝对文档路径列表；dag 为 first-design 或 change。automation=auto/full 时写入 enabled 的 automation profile；off 或省略不写。assurance_scope=contract|assurance（默认 assurance）写入 run.json。',
    parameters: {
      project: { type: 'string', required: true, description: '项目 ID（字母、数字、. _ -）' },
      docs: { type: 'string', required: true, description: '换行分隔的绝对文档路径' },
      run_id: { type: 'string', description: '可选的运行 ID' },
      dag: { type: 'string', description: 'first-design（默认）或 change' },
      automation: {
        type: 'string',
        description: 'off（默认）、auto 或 full；auto/full 写入 enabled profile',
      },
      automation_scope: {
        type: 'string',
        description: 'full（默认）或 incremental',
      },
      assurance_scope: {
        type: 'string',
        description: 'assurance（默认）或 contract；写入 run.json.assurance_scope',
      },
      root: { type: 'string', description: '运行根目录，默认 .atd' },
    },
    buildArgs(args) {
      const argv = ['init-run', '--project', args.project]
      for (const doc of lines(args.docs)) argv.push('--doc', doc)
      pushOptional(argv, '--run-id', args.run_id)
      pushOptional(argv, '--dag', args.dag)
      pushOptional(argv, '--automation', args.automation)
      pushOptional(argv, '--automation-scope', args.automation_scope)
      pushOptional(argv, '--assurance-scope', args.assurance_scope)
      pushOptional(argv, '--root', args.root)
      return argv
    },
  },
  {
    name: 'atd_plan_workflow',
    description:
      '统一入口的确定性 Run Router：检测项目状态并返回 workflow-plan-ir（意图、步骤与是否需要用户确认）。',
    parameters: {
      project: { type: 'string', required: true, description: '项目 ID（字母、数字、. _ -）' },
      docs: {
        type: 'string',
        description: '换行分隔的绝对文档路径；只做自动化时可省略',
      },
      root: { type: 'string', description: '运行根目录，默认 .atd' },
      baseline_dir: { type: 'string', description: '可选显式基线目录' },
      existing_run: { type: 'string', description: '可选显式进行中的运行目录' },
      automation: {
        type: 'string',
        description: 'off、auto（默认）或 full',
      },
      intent: {
        type: 'string',
        description: 'auto（默认）、design、change 或 automation',
      },
      out: { type: 'string', description: '可选计划输出路径' },
    },
    buildArgs(args) {
      const argv = ['plan-workflow', '--project', args.project]
      for (const doc of lines(args.docs)) argv.push('--doc', doc)
      pushOptional(argv, '--root', args.root)
      pushOptional(argv, '--baseline-dir', args.baseline_dir)
      pushOptional(argv, '--existing-run', args.existing_run)
      pushOptional(argv, '--automation', args.automation)
      pushOptional(argv, '--intent', args.intent)
      pushOptional(argv, '--out', args.out)
      argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_import_cases',
    description:
      '把仓库中的 Case YAML v2 导入为运行的 test-case-ir.json 与 import-report-ir.json。',
    parameters: {
      source: { type: 'string', required: true, description: 'Case YAML 文件或目录' },
      run_dir: { type: 'string', required: true },
      project: { type: 'string', required: true },
      task: { type: 'string', description: '可选任务 ID' },
      dry_run: { type: 'boolean', description: '只报告不写入产物' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'import-cases',
        '--source',
        args.source,
        '--run-dir',
        args.run_dir,
        '--project',
        args.project,
      ]
      pushOptional(argv, '--task', args.task)
      if (args.dry_run === true) argv.push('--dry-run')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_export_cases',
    description:
      '把 test-case-ir.json 导出为 Case YAML v2 文件（新增或更新的文件列表以 JSON 返回）。',
    parameters: {
      ir: { type: 'string', required: true, description: 'test-case-ir.json 路径' },
      out: { type: 'string', required: true, description: '输出目录' },
    },
    buildArgs: (args) => ['export-cases', '--ir', args.ir, '--out', args.out],
  },
  {
    name: 'atd_map_legacy_cases',
    description:
      '用显式 JSON/YAML 映射文件补全 legacy 用例的 requirement_ids、test_point_ids、design_method 与 test_data；只有所有用例完整时才允许发布 v2 基线。',
    parameters: {
      run_dir: { type: 'string', required: true },
      mapping: {
        type: 'string',
        required: true,
        description: 'JSON 或 YAML 映射文件路径',
      },
      apply: {
        type: 'boolean',
        description: '实际写入产物；默认 false（dry-run）',
      },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'map-legacy-cases',
        '--run-dir',
        args.run_dir,
        '--mapping',
        args.mapping,
      ]
      if (args.apply === true) argv.push('--apply')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_parse_docs',
    description:
      '在运行目录中把一份文档（Markdown/文本、OpenAPI、PDF、DOCX、XLSX）解析为 Document IR 或 Interface IR。',
    parameters: {
      run_dir: { type: 'string', required: true },
      doc: { type: 'string', required: true, description: '绝对文档路径' },
      document_id: { type: 'string', required: true },
      version: { type: 'string', required: true },
      format: {
        type: 'string',
        description: 'auto、markdown、text、openapi、pdf、docx 或 xlsx',
      },
      redact: {
        type: 'string',
        description: 'auto、none、secrets、pii 或 all（auto = secrets）',
      },
      out: { type: 'string', description: '可选输出路径' },
    },
    buildArgs(args) {
      const argv = [
        'parse-docs',
        '--run-dir',
        args.run_dir,
        '--doc',
        args.doc,
        '--document-id',
        args.document_id,
        '--version',
        args.version,
      ]
      pushOptional(argv, '--format', args.format)
      pushOptional(argv, '--redact', args.redact)
      pushOptional(argv, '--out', args.out)
      return argv
    },
  },
  {
    name: 'atd_validate',
    description: '按各自的 JSON Schema 校验运行中的所有产物。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['validate', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_build_traceability',
    description: '为运行构建可追溯性图和覆盖率。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['build-traceability', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_check_gate',
    description: '运行质量门禁：G1–G5、C-G1 或 C-G4。',
    parameters: {
      run_dir: { type: 'string', required: true },
      gate: { type: 'string', required: true, description: 'G1、G2、G3、G4、G5、C-G1 或 C-G4' },
    },
    buildArgs: (args) => ['check-gate', '--gate', args.gate, '--run-dir', args.run_dir],
  },
  {
    name: 'atd_check_rules',
    description: '对运行执行可机器检查的规则校验。',
    parameters: {
      run_dir: { type: 'string', required: true },
      rules_root: { type: 'string', description: '规则根目录，默认 rules' },
      scopes: { type: 'string', description: '逗号分隔的作用域，默认全部' },
      facts: { type: 'string', description: '逗号分隔的条件事实' },
    },
    buildArgs(args) {
      const argv = ['check-rules', '--run-dir', args.run_dir]
      pushOptional(argv, '--rules-root', args.rules_root)
      for (const scope of commas(args.scopes)) argv.push('--scope', scope)
      for (const fact of commas(args.facts)) argv.push('--facts', fact)
      return argv
    },
  },
  {
    name: 'atd_derive_obligations',
    description:
      '从来源 IR 与覆盖目录确定性生成覆盖义务台账 coverage-obligation-ir.json。',
    parameters: {
      run_dir: { type: 'string', required: true },
      catalog: { type: 'string', description: '可选的覆盖项目录路径' },
      out: { type: 'string', description: '可选输出路径' },
    },
    buildArgs(args) {
      const argv = ['derive-obligations', '--run-dir', args.run_dir]
      pushOptional(argv, '--catalog', args.catalog)
      pushOptional(argv, '--out', args.out)
      return argv
    },
  },
  {
    name: 'atd_check_coverage',
    description:
      '按测试点/用例证据与已验证豁免重新调和覆盖义务台账并计算 L2/L4 指标；' +
      '默认把结果持久化为 <run_dir>/artifacts/coverage-metrics.json（artifact_type ' +
      'coverage_metrics），并返回 JSON 摘要。',
    parameters: {
      run_dir: { type: 'string', required: true },
      out: { type: 'string', description: '可选覆盖率产物输出路径（默认 artifacts/coverage-metrics.json）' },
      json: { type: 'boolean', description: '输出 JSON 摘要' },
    },
    buildArgs(args) {
      const argv = ['check-coverage', '--run-dir', args.run_dir]
      pushOptional(argv, '--out', args.out)
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_revalidate_coverage',
    description:
      '变更流水线：必要时从基线引入覆盖义务台账后重新调和。',
    parameters: {
      run_dir: { type: 'string', required: true },
      baseline_dir: { type: 'string', description: '可选基线目录' },
      allow_uncovered: {
        type: 'boolean',
        description: '预设计阶段：uncovered 不算失败，仅 stale 阻塞',
      },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = ['revalidate-coverage', '--run-dir', args.run_dir]
      pushOptional(argv, '--baseline-dir', args.baseline_dir)
      if (args.allow_uncovered === true) argv.push('--allow-uncovered')
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_merge_risk_obligations',
    description:
      'A7 后合并 Risk IR：抬升风险层并补充新的高风险覆盖义务。',
    parameters: {
      run_dir: { type: 'string', required: true },
      catalog: { type: 'string' },
    },
    buildArgs(args) {
      const argv = ['merge-risk-obligations', '--run-dir', args.run_dir]
      pushOptional(argv, '--catalog', args.catalog)
      return argv
    },
  },
  {
    name: 'atd_review_obligations',
    description:
      '把评审员独立推导的义务并入台账，并写入合并审计。',
    parameters: {
      run_dir: { type: 'string', required: true },
      input: { type: 'string', required: true, description: 'review-obligations.json 路径' },
    },
    buildArgs: (args) => [
      'review-obligations',
      '--run-dir',
      args.run_dir,
      '--input',
      args.input,
    ],
  },
  {
    name: 'atd_sanitize_review_input',
    description:
      '把独立评审第一遍可读的来源产物复制到 review-input/ 并写净化清单。',
    parameters: {
      run_dir: { type: 'string', required: true },
      out: { type: 'string', description: '可选输出目录，默认 <run_dir>/review-input' },
      catalog: { type: 'string' },
    },
    buildArgs(args) {
      const argv = ['sanitize-review-input', '--run-dir', args.run_dir]
      pushOptional(argv, '--out', args.out)
      pushOptional(argv, '--catalog', args.catalog)
      return argv
    },
  },
  {
    name: 'atd_select_methods',
    description:
      '根据需求信号选择测试设计方法，并写出 method-selection.json。',
    parameters: {
      run_dir: { type: 'string', required: true },
      catalog: { type: 'string', description: '可选的方法目录路径' },
      out: { type: 'string', description: '可选输出路径' },
    },
    buildArgs(args) {
      const argv = ['select-methods', '--run-dir', args.run_dir]
      pushOptional(argv, '--catalog', args.catalog)
      pushOptional(argv, '--out', args.out)
      return argv
    },
  },
  {
    name: 'atd_select_rules',
    description: '按作用域和可选条件事实选择适用规则。',
    parameters: {
      rules_root: { type: 'string', description: '规则根目录，默认 rules' },
      scopes: { type: 'string', description: '逗号分隔的作用域，默认全部' },
      facts: { type: 'string', description: '逗号分隔的条件事实' },
      out: { type: 'string' },
    },
    buildArgs(args) {
      const argv = ['select-rules']
      pushOptional(argv, '--rules-root', args.rules_root)
      for (const scope of commas(args.scopes)) argv.push('--scope', scope)
      for (const fact of commas(args.facts)) argv.push('--facts', fact)
      pushOptional(argv, '--out', args.out)
      return argv
    },
  },
  {
    name: 'atd_plan',
    description: '在模块并行度受限的前提下计算下一批 DAG 任务。',
    parameters: {
      run_dir: { type: 'string', required: true },
      max_parallel: { type: 'number', description: '最大并行代理数，默认 4' },
    },
    buildArgs(args) {
      const argv = ['plan', '--run-dir', args.run_dir]
      if (typeof args.max_parallel === 'number') {
        argv.push('--max-parallel', String(args.max_parallel))
      }
      return argv
    },
  },
  {
    name: 'atd_group_modules',
    description: '按模块对测试点分组，并写出 module-groups.json 和 module-plan.json。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['group-modules', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_merge_cases',
    description: '合并各模块的用例产物，先逐个校验产物。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['merge-cases', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_render_doc',
    description: '为运行渲染测试设计或自动化报告。',
    parameters: {
      run_dir: { type: 'string', required: true },
      kind: { type: 'string' },
      baseline_dir: { type: 'string' },
    },
    buildArgs: (args) => {
      const argv = ['render-doc', '--run-dir', args.run_dir];
      if (args.kind) argv.push('--kind', args.kind);
      if (args.baseline_dir) argv.push('--baseline-dir', args.baseline_dir);
      return argv;
    },
  },
  {
    name: 'atd_update_phase',
    description: '把阶段状态迁移记录到 run.json。',
    parameters: {
      run_dir: { type: 'string', required: true },
      phase: { type: 'string', required: true },
      status: { type: 'string', required: true },
      agent: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'update-phase',
        '--run-dir',
        args.run_dir,
        '--phase',
        args.phase,
        '--status',
        args.status,
      ]
      pushOptional(argv, '--agent', args.agent)
      return argv
    },
  },
  {
    name: 'atd_emit_event',
    description: '追加一条结构化进度事件到 logs/audit.jsonl。',
    parameters: {
      run_dir: { type: 'string', required: true },
      event: { type: 'string', required: true },
      phase: { type: 'string', required: true },
      agent: { type: 'string' },
      module: { type: 'string' },
      status: { type: 'string' },
      message: { type: 'string' },
      artifact: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'emit-event',
        '--run-dir',
        args.run_dir,
        '--event',
        args.event,
        '--phase',
        args.phase,
      ]
      pushOptional(argv, '--agent', args.agent)
      pushOptional(argv, '--module', args.module)
      pushOptional(argv, '--status', args.status)
      pushOptional(argv, '--message', args.message)
      pushOptional(argv, '--artifact', args.artifact)
      return argv
    },
  },
  {
    name: 'atd_update_module',
    description: '记录 A6/C5 按模块 fan-out 的运行进度。',
    parameters: {
      run_dir: { type: 'string', required: true },
      phase: { type: 'string', required: true },
      module: { type: 'string', required: true },
      status: { type: 'string', required: true },
      agent: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'update-module',
        '--run-dir',
        args.run_dir,
        '--phase',
        args.phase,
        '--module',
        args.module,
        '--status',
        args.status,
      ]
      pushOptional(argv, '--agent', args.agent)
      return argv
    },
  },
  {
    name: 'atd_run_status',
    description: '返回确定性运行状态摘要（JSON）。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['run-status', '--run-dir', args.run_dir, '--json'],
  },
  {
    name: 'atd_run_card',
    description: '返回对话进度卡（Markdown，含控制台深链）。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['run-card', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_doc_diff',
    description: '根据两份文档构建确定性 Document Diff IR。',
    parameters: {
      old: { type: 'string', required: true },
      new: { type: 'string', required: true },
      out: { type: 'string', required: true },
      document_id: { type: 'string', required: true },
      old_version: { type: 'string', required: true },
      new_version: { type: 'string', required: true },
      run_dir: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'doc-diff',
        '--old',
        args.old,
        '--new',
        args.new,
        '--out',
        args.out,
        '--document-id',
        args.document_id,
        '--old-version',
        args.old_version,
        '--new-version',
        args.new_version,
      ]
      pushOptional(argv, '--run-dir', args.run_dir)
      return argv
    },
  },
  {
    name: 'atd_impact',
    description: '根据 Change IR 和可追溯性图构建确定性 Impact IR。',
    parameters: {
      run_dir: { type: 'string', required: true },
      change: { type: 'string', required: true },
      out: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'impact',
      '--run-dir',
      args.run_dir,
      '--change',
      args.change,
      '--out',
      args.out,
    ],
  },
  {
    name: 'atd_change_plan',
    description: '把受影响资产和用例按模块组织成变更工作项。',
    parameters: {
      run_dir: { type: 'string', required: true },
      impact: { type: 'string', required: true },
      out: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'change-plan',
      '--run-dir',
      args.run_dir,
      '--impact',
      args.impact,
      '--out',
      args.out,
    ],
  },
  {
    name: 'atd_change_set_from_run',
    description: '根据基线用例和合并后的用例 IR 构建变更集（需先执行 merge-incremental）。',
    parameters: {
      baseline_dir: { type: 'string', required: true },
      run_dir: { type: 'string', required: true },
      impact: { type: 'string', required: true },
      out: { type: 'string', required: true },
      base_version: { type: 'string' },
      target_version: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'change-set-from-run',
        '--baseline-dir',
        args.baseline_dir,
        '--run-dir',
        args.run_dir,
        '--impact',
        args.impact,
        '--out',
        args.out,
      ]
      pushOptional(argv, '--base-version', args.base_version)
      pushOptional(argv, '--target-version', args.target_version)
      return argv
    },
  },
  {
    name: 'atd_merge_incremental',
    description: '把基线用例与按模块的增量变更合并，保持未受影响的用例不变。',
    parameters: {
      baseline_dir: { type: 'string', required: true },
      run_dir: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'merge-incremental',
      '--baseline-dir',
      args.baseline_dir,
      '--run-dir',
      args.run_dir,
    ],
  },
  {
    name: 'atd_verify_regression',
    description: '确定性地验证未受影响的用例保持逐字节一致。',
    parameters: {
      baseline_dir: { type: 'string', required: true },
      run_dir: { type: 'string', required: true },
      change_set: { type: 'string', required: true },
      out: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'verify-regression',
      '--baseline-dir',
      args.baseline_dir,
      '--run-dir',
      args.run_dir,
      '--change-set',
      args.change_set,
      '--out',
      args.out,
    ],
  },
  {
    name: 'atd_publish_baseline',
    description: '在必需门禁通过后发布不可变基线。',
    parameters: {
      run_dir: { type: 'string', required: true },
      baseline_dir: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'publish-baseline',
      '--run-dir',
      args.run_dir,
      '--baseline-dir',
      args.baseline_dir,
    ],
  },
  {
    name: 'atd_compare_baseline',
    description: '按文件和用例 ID 比较两个基线。',
    parameters: {
      old: { type: 'string', required: true },
      new: { type: 'string', required: true },
    },
    buildArgs: (args) => ['compare-baseline', '--old', args.old, '--new', args.new],
  },
  {
    name: 'atd_eval',
    description: '按黄金数据集阈值评估运行结果。',
    parameters: {
      run_dir: { type: 'string', required: true },
      thresholds: { type: 'string', required: true },
    },
    buildArgs: (args) => [
      'eval',
      '--run-dir',
      args.run_dir,
      '--thresholds',
      args.thresholds,
    ],
  },
  {
    name: 'atd_change_set',
    description: '根据基线/候选资产映射和 Impact IR 构建变更集。',
    parameters: {
      base: { type: 'string', required: true },
      candidate: { type: 'string', required: true },
      impact: { type: 'string', required: true },
      out: { type: 'string', required: true },
      run_dir: { type: 'string' },
      base_version: { type: 'string' },
      target_version: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'change-set',
        '--base',
        args.base,
        '--candidate',
        args.candidate,
        '--impact',
        args.impact,
        '--out',
        args.out,
      ]
      pushOptional(argv, '--run-dir', args.run_dir)
      pushOptional(argv, '--base-version', args.base_version)
      pushOptional(argv, '--target-version', args.target_version)
      return argv
    },
  },
  {
    name: 'atd_validate_model_output',
    description:
      '在工具平面接收之前，把一份模型/代理 JSON 响应校验为草稿产物。',
    parameters: {
      file: { type: 'string', required: true },
      artifact_type: { type: 'string' },
    },
    buildArgs(args) {
      const argv = ['validate-model-output', '--file', args.file]
      pushOptional(argv, '--artifact-type', args.artifact_type)
      return argv
    },
  },
  {
    name: 'atd_transition_artifact',
    description:
      '执行一次合法的产物生命周期迁移（draft 到 published），并记录到 run.json。',
    parameters: {
      run_dir: { type: 'string', required: true },
      artifact: { type: 'string', required: true },
      to: { type: 'string', required: true },
      quality_status: { type: 'string' },
    },
    buildArgs(args) {
      const argv = [
        'transition-artifact',
        '--run-dir',
        args.run_dir,
        '--artifact',
        args.artifact,
        '--to',
        args.to,
      ]
      pushOptional(argv, '--quality-status', args.quality_status)
      return argv
    },
  },
  {
    name: 'atd_verify_lifecycle',
    description:
      '校验内容哈希、生命周期状态、运行台账和不可变基线。',
    parameters: {
      run_dir: { type: 'string', required: true },
      baseline_dir: { type: 'string' },
      strict: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = ['verify-lifecycle', '--run-dir', args.run_dir]
      pushOptional(argv, '--baseline-dir', args.baseline_dir)
      if (args.strict === true) argv.push('--strict')
      return argv
    },
  },
  {
    name: 'atd_redact',
    description:
      '对文本中的 secrets 或 PII 脱敏，并报告确定性发现。',
    parameters: {
      doc: { type: 'string', required: true },
      out: { type: 'string' },
      mode: { type: 'string', description: 'none、secrets、pii 或 all' },
    },
    buildArgs(args) {
      const argv = ['redact', '--doc', args.doc]
      pushOptional(argv, '--out', args.out)
      pushOptional(argv, '--mode', args.mode)
      return argv
    },
  },
  {
    name: 'atd_security_check',
    description: '检查路径是否在 ATD_ALLOWED_ROOTS 内。',
    parameters: { path: { type: 'string', required: true } },
    buildArgs: (args) => ['security-check', '--path', args.path],
  },
  {
    name: 'atd_recover_lifecycle',
    description:
      '在迁移中断后，于运行锁下完成未决的生命周期事务。',
    parameters: { run_dir: { type: 'string', required: true } },
    buildArgs: (args) => ['recover-lifecycle', '--run-dir', args.run_dir],
  },
  {
    name: 'atd_migrate_run',
    description:
      '对旧式运行执行 dry-run 或实际应用标准哈希封存与生命周期台账迁移。',
    parameters: {
      run_dir: { type: 'string', required: true },
      apply: { type: 'boolean', description: '实际应用变更；默认仅 dry-run' },
    },
    buildArgs(args) {
      const argv = ['migrate-run', '--run-dir', args.run_dir]
      if (args.apply === true) argv.push('--apply')
      return argv
    },
  },
  {
    name: 'atd_ask_decision',
    description:
      '创建一条人工决策记录；只有编排层可以调用。options 是换行分隔的 id=label[:description]。',
    parameters: {
      run_dir: { type: 'string', required: true },
      phase: { type: 'string', required: true },
      kind: {
        type: 'string',
        required: true,
        description: 'clarify、choose 或 confirm',
      },
      question: { type: 'string', required: true },
      context: { type: 'string' },
      options: {
        type: 'string',
        description: '换行分隔的 id=label[:description]',
      },
      allow_custom: { type: 'boolean' },
      blocking: { type: 'boolean' },
      expires_at: { type: 'string' },
      source_refs: { type: 'string', description: '换行分隔的 JSON 对象' },
      dedupe_key: { type: 'string' },
      agent: { type: 'string' },
      id: { type: 'string' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'ask-decision',
        '--run-dir',
        args.run_dir,
        '--phase',
        args.phase,
        '--kind',
        args.kind,
        '--question',
        args.question,
      ]
      pushOptional(argv, '--context', args.context)
      for (const option of lines(args.options)) argv.push('--option', option)
      if (args.allow_custom === true) argv.push('--allow-custom')
      if (args.blocking === true) argv.push('--blocking')
      pushOptional(argv, '--expires-at', args.expires_at)
      for (const ref of lines(args.source_refs)) argv.push('--source-ref', ref)
      pushOptional(argv, '--dedupe-key', args.dedupe_key)
      pushOptional(argv, '--agent', args.agent)
      pushOptional(argv, '--id', args.id)
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_answer_decision',
    description:
      '记录人对一条决策的回答；只记录人的回答，代理不得自答。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true },
      option_id: { type: 'string' },
      custom: { type: 'string' },
      via: {
        type: 'string',
        required: true,
        description: 'cli 或 console',
      },
      by: { type: 'string' },
      json: { type: 'boolean' },
      no_notify: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = [
        'answer-decision',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
        '--via',
        args.via,
      ]
      pushOptional(argv, '--option-id', args.option_id)
      pushOptional(argv, '--custom', args.custom)
      pushOptional(argv, '--by', args.by)
      if (args.json === true) argv.push('--json')
      if (args.no_notify === true) argv.push('--no-notify')
      return argv
    },
  },
  {
    name: 'atd_get_decision',
    description: '读取一条决策记录。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = ['get-decision', '--run-dir', args.run_dir, '--id', args.id]
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_list_decisions',
    description: '列出运行中的决策；可按状态过滤。',
    parameters: {
      run_dir: { type: 'string', required: true },
      status: {
        type: 'string',
        description: 'open、answered、expired、cancelled 或 all',
      },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = ['list-decisions', '--run-dir', args.run_dir]
      pushOptional(argv, '--status', args.status)
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_wait_for_decisions',
    description:
      '等待指定的决策全部回答/取消/过期；用于创建阻塞决策后等待人工回答。',
    parameters: {
      run_dir: { type: 'string', required: true },
      ids: { type: 'string', description: '逗号分隔的决策 ID' },
      timeout: { type: 'number', description: '超时秒数，默认 3600' },
      poll_ms: { type: 'number', description: '轮询间隔毫秒，默认 1000' },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = [
        'wait-for-decisions',
        '--run-dir',
        args.run_dir,
        '--ids',
        args.ids,
      ]
      if (typeof args.timeout === 'number') argv.push('--timeout', String(args.timeout))
      if (typeof args.poll_ms === 'number') argv.push('--poll-ms', String(args.poll_ms))
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_consume_decision',
    description: '标记一条已回答决策已被会话读取。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true },
      by: { type: 'string' },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = [
        'consume-decision',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
      ]
      pushOptional(argv, '--by', args.by)
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_cancel_decision',
    description: '取消一条 open/expired 决策（编排层）。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true },
      reason: { type: 'string' },
      json: { type: 'boolean' },
    },
    buildArgs(args) {
      const argv = [
        'cancel-decision',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
      ]
      pushOptional(argv, '--reason', args.reason)
      if (args.json === true) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_derive_automation_design',
    description:
      '从 test-case-ir 与 Interface IR 确定性推导 automation-design-ir 和 keyword-ir；默认写入，dry_run 只计算。',
    parameters: {
      run_dir: { type: 'string', required: true },
      project: { type: 'string', required: true },
      task: { type: 'string', description: '可选任务 ID' },
      interface: { type: 'string', description: '可选显式 Interface IR 路径' },
      keyword_registry: {
        type: 'string',
        description: '可选关键字注册表 JSON 路径',
      },
      dry_run: { type: 'boolean', description: '只计算不写产物' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'derive-automation-design',
        '--run-dir',
        args.run_dir,
        '--project',
        args.project,
      ]
      pushOptional(argv, '--task', args.task)
      pushOptional(argv, '--interface', args.interface)
      pushOptional(argv, '--keyword-registry', args.keyword_registry)
      if (args.dry_run === true) argv.push('--dry-run')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_plan_automation',
    description:
      '把 automation-design-ir 映射为确定性的自动化代码目标、场景、环境与分片，写 automation-plan-ir。',
    parameters: {
      run_dir: { type: 'string', required: true },
      project: { type: 'string', required: true },
      task: { type: 'string' },
      code_root: {
        type: 'string',
        description: '代码根目录，默认 <run_dir>/workspace/code，必须位于 run_dir 内',
      },
      env_type: { type: 'string', description: '环境类型，默认 default' },
      testbed: { type: 'string', description: '可选测试床名称' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'plan-automation',
        '--run-dir',
        args.run_dir,
        '--project',
        args.project,
      ]
      pushOptional(argv, '--task', args.task)
      pushOptional(argv, '--code-root', args.code_root)
      pushOptional(argv, '--env-type', args.env_type)
      pushOptional(argv, '--testbed', args.testbed)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_scaffold_automation',
    description:
      '按 automation-plan-ir 在 run-local staging workspace 生成可导入的 pytest 骨架和 code-manifest；不执行测试。',
    parameters: {
      run_dir: { type: 'string', required: true },
      project: { type: 'string', required: true },
      task: { type: 'string' },
      code_root: {
        type: 'string',
        description: '代码根目录，默认 <run_dir>/workspace/code，必须位于 run_dir 内',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'scaffold-automation',
        '--run-dir',
        args.run_dir,
        '--project',
        args.project,
      ]
      pushOptional(argv, '--task', args.task)
      pushOptional(argv, '--code-root', args.code_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_sync_automation_code',
    description:
      '重新哈希已填充的自动化代码，更新 code-manifest 的 content_hash、status 与 updated_by；不执行测试。',
    parameters: {
      run_dir: { type: 'string', required: true },
      manifest: { type: 'string', description: '可选 code-manifest 路径' },
      code_root: { type: 'string', description: '可选代码根目录' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['sync-automation-code', '--run-dir', args.run_dir]
      pushOptional(argv, '--manifest', args.manifest)
      pushOptional(argv, '--code-root', args.code_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_validate_code',
    description:
      '对 code-manifest 中的生成代码做静态校验（哈希、结构、危险调用、密钥、恒真断言），写 code-validation-report。',
    parameters: {
      run_dir: { type: 'string', required: true },
      manifest: { type: 'string', description: '可选 code-manifest 路径' },
      code_root: { type: 'string', description: '可选代码根目录' },
      json: { type: 'boolean', description: '输出 JSON 校验报告' },
    },
    buildArgs(args) {
      const argv = ['validate-code', '--run-dir', args.run_dir]
      pushOptional(argv, '--manifest', args.manifest)
      pushOptional(argv, '--code-root', args.code_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_preflight_execution',
    description:
      '运行执行环境预检（Python/pytest/代码根），写 preflight-report-ir；默认 provider 为 pytest-local。',
    parameters: {
      run_dir: { type: 'string', required: true },
      provider: {
        type: 'string',
        description: 'mock-pytest 或 pytest-local（默认 pytest-local）',
      },
      code_root: { type: 'string', description: '可选代码根目录' },
      env_profile: {
        type: 'string',
        description:
          '可选环境配置路径；省略时读取 <run_dir>/artifacts/environment-profile-ir.json',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['preflight-execution', '--run-dir', args.run_dir]
      pushOptional(argv, '--provider', args.provider)
      pushOptional(argv, '--code-root', args.code_root)
      pushOptional(argv, '--env-profile', args.env_profile)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_execute_automation',
    description:
      '按 automation-plan-ir 执行测试并写 execution-report-ir；默认 mock-pytest（仅契约/门禁演示），真实执行必须显式 provider=pytest-local。预检失败时不写执行报告。',
    parameters: {
      run_dir: { type: 'string', required: true },
      provider: {
        type: 'string',
        description: 'mock-pytest（默认）或 pytest-local',
      },
      code_root: { type: 'string', description: '可选代码根目录' },
      env_profile: {
        type: 'string',
        description:
          '可选环境配置路径；省略时读取 <run_dir>/artifacts/environment-profile-ir.json',
      },
      plan: {
        type: 'string',
        description:
          '可选计划文件；默认 artifacts/automation-plan-ir.json，增量运行传 automation-plan-incremental-ir.json',
      },
      mock_results: {
        type: 'string',
        description: 'mock-pytest 的逐用例结果文件（JSON 数组或 {results:[...]}）',
      },
      timeout_ms: { type: 'number', description: '执行超时毫秒数' },
      append: {
        type: 'boolean',
        description: '追加到既有 execution-report-ir，保留之前的 runs[]',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['execute-automation', '--run-dir', args.run_dir]
      pushOptional(argv, '--provider', args.provider)
      pushOptional(argv, '--plan', args.plan)
      pushOptional(argv, '--code-root', args.code_root)
      pushOptional(argv, '--env-profile', args.env_profile)
      pushOptional(argv, '--mock-results', args.mock_results)
      if (typeof args.timeout_ms === 'number') {
        argv.push('--timeout-ms', String(args.timeout_ms))
      }
      if (args.append === true) argv.push('--append')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_record_execution',
    description:
      '把一份原始执行结果 JSON 规范化并写 execution-report-ir；不做通过判定，E-G3 决定门禁。',
    parameters: {
      run_dir: { type: 'string', required: true },
      raw: { type: 'string', required: true, description: '原始执行结果 JSON 路径' },
      plan: {
        type: 'string',
        description:
          '可选计划文件；默认 artifacts/automation-plan-ir.json，增量运行传 automation-plan-incremental-ir.json',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['record-execution', '--run-dir', args.run_dir, '--raw', args.raw]
      pushOptional(argv, '--plan', args.plan)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_check_automation_gate',
    description:
      '运行自动化门禁 E-G1–E-G5（full）或 E-C-G1–E-C-G5（incremental），写 gates/<gate>.json 并登记 run.json.gates。增量门禁需要 baseline_dir；E-C-G1 可选 change_set。allow_mock 只用于 conformance/测试，真实保障不得开启；allow_flaky 只用于 conformance，把高风险 flaky 降级为警告。',
    parameters: {
      gate: {
        type: 'string',
        required: true,
        description: 'E-G1–E-G5 或 E-C-G1–E-C-G5',
      },
      run_dir: { type: 'string', required: true },
      baseline_dir: {
        type: 'string',
        description: 'E-C-G1–E-C-G5 必需的已发布基线目录；E-G* 忽略',
      },
      change_set: {
        type: 'string',
        description: 'E-C-G1 可选变更集路径（相对 run_dir）；缺失时按基线自动构建',
      },
      allow_mock: {
        type: 'boolean',
        description: '仅 conformance/测试使用；真实保障不得用于放行 mock 证据',
      },
      allow_flaky: {
        type: 'boolean',
        description: '仅 conformance/测试使用；把高风险 flaky 用例降级为警告',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'check-automation-gate',
        '--gate',
        args.gate,
        '--run-dir',
        args.run_dir,
      ]
      pushOptional(argv, '--baseline-dir', args.baseline_dir)
      pushOptional(argv, '--change-set', args.change_set)
      if (args.allow_mock === true) argv.push('--allow-mock')
      if (args.allow_flaky === true) argv.push('--allow-flaky')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_publish_automation_code',
    description:
      '按封存基线 automation-baseline-manifest.json 的 code_files[] 把代码复制到 target_root；默认执行复制，dry_run 仅预演，写 publish-record.json。assurance_scope=contract 的基线默认阻断，需显式 allow_contract。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      baseline_dir: {
        type: 'string',
        required: true,
        description: '已封存基线目录',
      },
      target_root: {
        type: 'string',
        required: true,
        description: '目标仓库根目录',
      },
      force: {
        type: 'boolean',
        description: '覆盖内容不同的既有目标文件',
      },
      dry_run: {
        type: 'boolean',
        description: '只计算动作，不写目标文件',
      },
      allow_contract: {
        type: 'boolean',
        description: '允许发布 assurance_scope=contract 的基线',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'publish-automation-code',
        '--run-dir',
        args.run_dir,
        '--baseline-dir',
        args.baseline_dir,
        '--target-root',
        args.target_root,
      ]
      if (args.force === true) argv.push('--force')
      if (args.dry_run === true) argv.push('--dry-run')
      if (args.allow_contract === true) argv.push('--allow-contract')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_seal_automation_baseline',
    description:
      '把已通过 E-G5/E-C-G5 的运行封存为不可变基线（目标目录必须不存在）。E-C-G5 会写入 parent_baseline_id 与 change_set_hash；只封存，不发布到目标仓库。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      baseline_dir: {
        type: 'string',
        required: true,
        description: '新基线目录（必须尚不存在）',
      },
      gate: {
        type: 'string',
        description: 'E-G5 或 E-C-G5；缺省按 automation profile 推导',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'seal-automation-baseline',
        '--run-dir',
        args.run_dir,
        '--baseline-dir',
        args.baseline_dir,
      ]
      pushOptional(argv, '--gate', args.gate)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_verify_automation_baseline',
    description:
      '只读校验自动化基线 manifest 的文件哈希，并在给出 target_root 时检查目标文件是否漂移。',
    parameters: {
      baseline_dir: {
        type: 'string',
        required: true,
        description: '已封存的基线目录',
      },
      target_root: {
        type: 'string',
        description: '可选目标仓库根目录；给出时校验目标文件哈希',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'verify-automation-baseline',
        '--baseline-dir',
        args.baseline_dir,
      ]
      pushOptional(argv, '--target-root', args.target_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_approve_automation_artifacts',
    description:
      '按各 owning 模块的 content_hash 口径批准自动化产物。pre-review：code-manifest（E-G2/E-C-G2）与 execution-report（E-G3/E-C-G3），必须在写评审前执行；post-review：automation-review-report 与 automation-coverage（E-G4/E-C-G4），必须在 E-G4 之后执行。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      phase: {
        type: 'string',
        description: 'pre-review、post-review 或 all（默认）',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['approve-automation-artifacts', '--run-dir', args.run_dir]
      pushOptional(argv, '--phase', args.phase)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_analyze_flakes',
    description:
      '读取 execution-report-ir 的多次 runs，按代码哈希与环境指纹判定 flaky 并写 flake-report-ir；高风险 flaky 会被 E-G3/E-G4 阻断。',
    parameters: {
      run_dir: { type: 'string', required: true },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['analyze-flakes', '--run-dir', args.run_dir]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_automation_review_input',
    description:
      '计算 E-G4 评审报告必须绑定的 input_manifest_hash（plan、code-manifest、execution-report 三者 content_hash 的规范化哈希）；缺少任一产物时退出码为 1。',
    parameters: {
      run_dir: { type: 'string', required: true },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['automation-review-input', '--run-dir', args.run_dir]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_automation_change_set',
    description:
      '比较已发布基线与新运行的 test-case-ir / automation-plan-ir / code-manifest，写 automation-change-set；输出新增、移除、变更、未变用例数与受影响代码。',
    parameters: {
      baseline_dir: { type: 'string', required: true, description: '基线目录' },
      run_dir: { type: 'string', required: true, description: '新运行目录' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'automation-change-set',
        '--baseline-dir',
        args.baseline_dir,
        '--run-dir',
        args.run_dir,
      ]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_plan_incremental_automation',
    description:
      '基于 automation-change-set 计算增量自动化计划并写 automation-plan-incremental-ir：只带出受影响用例与代码，未变更用例保留基线哈希，移除用例的代码进入 removed_code。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '新运行目录' },
      baseline_dir: { type: 'string', required: true, description: '基线目录' },
      change_set: {
        type: 'string',
        description: '可选变更集路径（相对 run_dir）；缺失时按基线自动构建',
      },
      code_root: {
        type: 'string',
        description: '可选代码根；默认沿用 automation-plan-ir 的 code_root',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'plan-incremental-automation',
        '--run-dir',
        args.run_dir,
        '--baseline-dir',
        args.baseline_dir,
      ]
      pushOptional(argv, '--change-set', args.change_set)
      pushOptional(argv, '--code-root', args.code_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_scaffold_incremental_automation',
    description:
      '按增量计划只重写受影响文件、保留未受影响文件及其哈希，并删除已移除用例的生成代码，同时更新 code-manifest。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '新运行目录' },
      baseline_dir: { type: 'string', required: true, description: '基线目录' },
      code_root: {
        type: 'string',
        description: '可选代码根；默认沿用增量计划的 code_root',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'scaffold-incremental-automation',
        '--run-dir',
        args.run_dir,
        '--baseline-dir',
        args.baseline_dir,
      ]
      pushOptional(argv, '--code-root', args.code_root)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_open_review',
    description:
      '打开某个 HITL 阶段的第 1 轮人工评审；由编排层调用，代理不得自行打开或代替人提交评审。',
    parameters: {
      run_dir: { type: 'string', required: true },
      stage: {
        type: 'string',
        required: true,
        description: 'requirement、strategy、test_points 或 cases',
      },
      phase: { type: 'string' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'open-review',
        '--run-dir',
        args.run_dir,
        '--stage',
        args.stage,
      ]
      pushOptional(argv, '--phase', args.phase)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_get_review',
    description: '读取一条评审记录，或某阶段当前轮次的评审记录。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', description: '评审 ID；与 stage 二选一' },
      stage: {
        type: 'string',
        description: 'requirement、strategy、test_points 或 cases',
      },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = ['get-review', '--run-dir', args.run_dir]
      pushOptional(argv, '--id', args.id)
      pushOptional(argv, '--stage', args.stage)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_list_reviews',
    description:
      '列出评审轮次；可按阶段或状态过滤，用 all_rounds 包含历史轮次。',
    parameters: {
      run_dir: { type: 'string', required: true },
      stage: {
        type: 'string',
        description: 'requirement、strategy、test_points 或 cases',
      },
      status: {
        type: 'string',
        description: 'open、changes_requested、approved、cancelled 或 all',
      },
      all_rounds: { type: 'boolean', description: '包含历史轮次' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = ['list-reviews', '--run-dir', args.run_dir]
      pushOptional(argv, '--stage', args.stage)
      pushOptional(argv, '--status', args.status)
      if (args.all_rounds === true) argv.push('--all-rounds')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_mark_review_item',
    description:
      '把评审条目标记为有问题并记录说明；这是人的操作，代理不得调用。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true, description: '评审 ID' },
      item: { type: 'string', required: true, description: '产物条目 ID' },
      note: { type: 'string', required: true, description: '问题说明' },
      suggestion: { type: 'string', description: '可选的修改建议' },
      by: { type: 'string', description: '评审人' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'mark-review-item',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
        '--item',
        args.item,
        '--note',
        args.note,
      ]
      pushOptional(argv, '--suggestion', args.suggestion)
      pushOptional(argv, '--by', args.by)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_unmark_review_item',
    description:
      '取消评审条目的问题标记；这是人的操作，代理不得调用。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true, description: '评审 ID' },
      item: { type: 'string', required: true, description: '产物条目 ID' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'unmark-review-item',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
        '--item',
        args.item,
      ]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_submit_review',
    description:
      '由人提交评审：没有问题即通过，有问题则请求返工；这是人的结论，代理不得调用。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true, description: '评审 ID' },
      by: { type: 'string', description: '评审人' },
      no_notify: { type: 'boolean', description: '不唤醒会话' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'submit-review',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
      ]
      pushOptional(argv, '--by', args.by)
      if (args.no_notify === true) argv.push('--no-notify')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_reopen_review',
    description:
      '返工完成后按声明范围打开新一轮评审；items 是逗号分隔的条目 ID。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true, description: '上一轮评审 ID' },
      items: { type: 'string', description: '逗号分隔的返工条目 ID' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'reopen-review',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
      ]
      pushOptional(argv, '--items', args.items)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_check_review',
    description:
      '检查某阶段评审是否通过；阶段推进到 passed 之前必须用它确认门禁结论。',
    parameters: {
      run_dir: { type: 'string', required: true },
      stage: {
        type: 'string',
        required: true,
        description: 'requirement、strategy、test_points 或 cases',
      },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'check-review',
        '--run-dir',
        args.run_dir,
        '--stage',
        args.stage,
      ]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_cancel_review',
    description: '取消一条未完成的评审（编排层）。',
    parameters: {
      run_dir: { type: 'string', required: true },
      id: { type: 'string', required: true, description: '评审 ID' },
      reason: { type: 'string', description: '取消原因' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = [
        'cancel-review',
        '--run-dir',
        args.run_dir,
        '--id',
        args.id,
      ]
      pushOptional(argv, '--reason', args.reason)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_get_hitl',
    description: '读取项目 HITL 配置，返回各阶段是否启用人工评审。',
    parameters: {
      root: { type: 'string', required: true, description: '运行根目录，默认 .atd' },
      project: { type: 'string', required: true, description: '项目 ID' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = ['get-hitl', '--root', args.root, '--project', args.project]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_set_hitl',
    description:
      '修改项目 HITL 配置；enable 与 disable 是逗号分隔的阶段列表，只影响之后新建的运行。',
    parameters: {
      root: { type: 'string', required: true, description: '运行根目录，默认 .atd' },
      project: { type: 'string', required: true, description: '项目 ID' },
      enable: { type: 'string', description: '逗号分隔的启用阶段' },
      disable: { type: 'string', description: '逗号分隔的停用阶段' },
      json: { type: 'boolean', description: '输出 JSON（默认 true）' },
    },
    buildArgs(args) {
      const argv = ['set-hitl', '--root', args.root, '--project', args.project]
      pushOptional(argv, '--enable', args.enable)
      pushOptional(argv, '--disable', args.disable)
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_build_automation_coverage',
    description:
      '从 test-case-ir、automation-design-ir、automation-plan-ir 与 code-manifest（可选 execution-report-ir / flake-report-ir）推导 designed、automated、verified 三层覆盖台账，写 automation-coverage-ir；缺少必需产物时退出码为 1。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['build-automation-coverage', '--run-dir', args.run_dir]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_import_environment_profile',
    description:
      '读取 YAML/JSON 环境配置，规范化并写 environment-profile-ir；明文秘密、相对 URL 或未知能力会被拒绝。默认 apply，apply 为 false 时只计算不写盘。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      project_id: { type: 'string', required: true, description: '项目 ID' },
      file: {
        type: 'string',
        required: true,
        description: 'YAML 或 JSON 环境配置文件',
      },
      task_id: { type: 'string', description: '可选任务 ID' },
      apply: {
        type: 'boolean',
        description: '是否写盘（默认 true）；false 等价于 --dry-run',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'import-environment-profile',
        '--run-dir',
        args.run_dir,
        '--project',
        args.project_id,
        '--file',
        args.file,
      ]
      pushOptional(argv, '--task', args.task_id)
      if (args.apply === false) argv.push('--dry-run')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_create_case_set_manifest',
    description:
      '扫描用例集目录，声明唯一可写来源并写 case-set-manifest；同时存在 YAML 与 JSON 且未指定 source_format 时报 E_DUAL_SOURCE。默认 apply，apply 为 false 时只计算不写盘。',
    parameters: {
      source_root: { type: 'string', required: true, description: '用例集目录' },
      source_format: {
        type: 'string',
        description: '显式声明 yaml 或 json；省略时按目录内容推断',
      },
      apply: {
        type: 'boolean',
        description: '是否写盘（默认 true）；false 等价于 --dry-run',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'create-case-set-manifest',
        '--source-root',
        args.source_root,
      ]
      pushOptional(argv, '--format', args.source_format)
      if (args.apply === false) argv.push('--dry-run')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_validate_case_set_manifest',
    description:
      '校验 case-set-manifest 与用例源是否一致；清单缺失、case_count 不符或同时存在两种来源时退出码为 1。',
    parameters: {
      source_root: { type: 'string', required: true, description: '用例集目录' },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'validate-case-set-manifest',
        '--source-root',
        args.source_root,
      ]
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_scaffold_keyword',
    description:
      '按 keyword-ir 的 path 与 signature 生成确定性 Python 关键字骨架，绝不覆盖已有实现；默认 apply，apply 为 false 时只计算不写文件。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      keyword_id: { type: 'string', required: true, description: '关键字 ID' },
      keywords_root: {
        type: 'string',
        description: '可选关键字根目录；默认 <run_dir>/workspace',
      },
      apply: {
        type: 'boolean',
        description: '是否写盘（默认 true）；false 等价于 --dry-run',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = [
        'scaffold-keyword',
        '--run-dir',
        args.run_dir,
        '--keyword-id',
        args.keyword_id,
      ]
      pushOptional(argv, '--keywords-root', args.keywords_root)
      if (args.apply === false) argv.push('--dry-run')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_verify_keyword',
    description:
      '校验 keyword-ir 中的关键字实现，回写 implemented/verified/failed/missing 状态与哈希；' +
      'with_execution 为 true 时读取最新执行报告，引用用例全部通过且非 flaky 才提升为 verified。' +
      '任一结果为 failed 或 missing 时退出码为 1。默认 apply，apply 为 false 时只计算不写 keyword-ir。',
    parameters: {
      run_dir: { type: 'string', required: true, description: '运行目录' },
      keyword_id: {
        type: 'string',
        description: '只校验该关键字；省略时校验全部条目',
      },
      keywords_root: {
        type: 'string',
        description: '可选关键字根目录；默认 <run_dir>/workspace',
      },
      apply: {
        type: 'boolean',
        description: '是否回写 keyword-ir（默认 true）；false 等价于 --dry-run',
      },
      with_execution: {
        type: 'boolean',
        description:
          '是否用最新执行报告的证据把 implemented 提升为 verified（默认 false）',
      },
      json: { type: 'boolean', description: '输出 JSON' },
    },
    buildArgs(args) {
      const argv = ['verify-keyword', '--run-dir', args.run_dir]
      pushOptional(argv, '--keyword-id', args.keyword_id)
      pushOptional(argv, '--keywords-root', args.keywords_root)
      if (args.apply === false) argv.push('--dry-run')
      if (args.with_execution === true) argv.push('--with-execution')
      if (args.json !== false) argv.push('--json')
      return argv
    },
  },
  {
    name: 'atd_console',
    transport: 'node',
    description:
      '启动、停止或查询 ATD 本地控制台。start 返回带 token 的本地 URL；' +
      'stop 结束实例；status 只查询。控制台只读运行数据，规则编辑写入项目覆盖层。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'start、stop 或 status',
      },
      root: { type: 'string', description: '运行根目录，默认 .atd' },
      port: { type: 'number', description: '可选端口；0 表示由系统分配' },
      rules_root: {
        type: 'string',
        description: '可选的项目可写规则目录，默认 <root 的父目录>/rules',
      },
    },
  },
]
