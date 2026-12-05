import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import type { ConsoleConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

export interface ProductFixture {
  root: string;
  config: ConsoleConfig;
}

export async function createProductFixture(): Promise<ProductFixture> {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-'));
  const write = async (path: string, body: string) => {
    const abs = join(root, path);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, body);
  };

  await write(
    'cases/交易/订单退款/cases.yaml',
    `- case_code: TC-RF-001
  name: 全额退款后订单状态变为已退款
  path: 退款流程/全额退款
  case_type: 功能用例
  priority: Level1
  content:
    preconditions: [订单已支付]
    steps:
      - step: 调用退款接口
        expected: 退款申请创建成功
  test_point_ids: [TP-RF-001]
  requirement_ids: [REQ-RF-001]
`,
  );
  await write(
    'cases/交易/订单退款/test_TC_RF_001.py',
    'def test_refund():\n    assert True\n',
  );
  await write(
    'cases/交易/订单退款/test_misc.py',
    'def test_misc():\n    assert True\n',
  );
  await write('specs/交易/订单退款/design.md', '# 退款设计\n\n退款流程设计。\n');
  await write(
    'cases/会员/等级体系/cases.yaml',
    `- case_code: TC-MB-001
  name: 等级升级
  path: 等级/升级
  case_type: 功能用例
  priority: Level2
  content:
    preconditions: []
    steps: [{ step: 达到升级条件, expected: 等级提升 }]
`,
  );
  await write('specs/会员/等级体系/notes.md', '# 等级体系\n');
  await write('keywords/order.py', 'KEYWORD = True\n');
  await write('resources/data.json', '{"ok":true}\n');

  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'import product'], { cwd: root });

  return {
    root,
    config: loadConfig({
      pluginRoot: repoRoot,
      productRoot: root,
      root: join(root, '.atd'),
      token: TOKEN,
    }),
  };
}
