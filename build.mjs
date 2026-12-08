#!/usr/bin/env node
/** 从规范的 ATD 资产构建宿主包（build.py 的 Node 版）。 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build as esbuild } from 'esbuild';
import { parse as parseYaml } from 'yaml';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PLUGIN_NAME = 'atd-test-design';
const COPY_DIRS = [
  'schemas',
  'skills',
  'rules',
  'methods',
  'experience',
  'coverage',
  'orchestration',
  'tools',
  'runtime/contracts',
  'runtime/profiles',
  'runtime/capabilities',
];
const IGNORED_DIRS = new Set(['node_modules', '__pycache__']);
const IGNORED_SUFFIXES = ['.py', '.pyc', '.tmp', '.ts'];

let helpersPromise;

/** 用 esbuild 把 versions/workflow_gen 打成临时 ESM，供本脚本导入。 */
async function loadAtdHelpers() {
  if (helpersPromise) return helpersPromise;
  helpersPromise = (async () => {
    const versionsPath = join(ROOT, 'tools', 'atd', 'versions.ts');
    const workflowPath = join(ROOT, 'tools', 'atd', 'workflow_gen.ts');
    const result = await esbuild({
      stdin: {
        contents:
          `export { loadVersions } from ${JSON.stringify(versionsPath)};\n` +
          `export { writeDshWorkflow } from ${JSON.stringify(workflowPath)};\n`,
        resolveDir: ROOT,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      banner: {
        js:
          "import { createRequire as __createRequire } from 'node:module'; " +
          'const require = __createRequire(import.meta.url);',
      },
      write: false,
    });
    const directory = mkdtempSync(join(tmpdir(), 'atd-build-helpers-'));
    const modulePath = join(directory, 'helpers.mjs');
    writeFileSync(modulePath, result.outputFiles[0].text, 'utf8');
    try {
      const module = await import(pathToFileURL(modulePath).href);
      return module;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  })();
  return helpersPromise;
}

function shouldIgnore(name) {
  if (IGNORED_DIRS.has(name)) return true;
  return IGNORED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function copyTree(source, target) {
  if (!existsSync(source)) return;
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  copyRecursive(source, target);
}

function copyRecursive(source, target) {
  const info = statSync(source);
  if (info.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(source).sort()) {
      if (shouldIgnore(name)) continue;
      copyRecursive(join(source, name), join(target, name));
    }
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, readFileSync(source));
}

function npmInstallIfMissing(directory) {
  if (existsSync(join(directory, 'node_modules'))) return;
  execFileSync(npmCommand(), ['ci'], { cwd: directory, stdio: 'inherit' });
}

function npmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function buildConsole(repoRoot) {
  const consoleDir = join(repoRoot, 'console');
  const web = join(consoleDir, 'web');
  npmInstallIfMissing(consoleDir);
  npmInstallIfMissing(web);
  execFileSync(npmCommand(), ['run', 'build'], {
    cwd: consoleDir,
    stdio: 'inherit',
  });
  execFileSync(npmCommand(), ['run', 'build'], { cwd: web, stdio: 'inherit' });
  return consoleDir;
}

function copyConsole(repoRoot, target) {
  const consoleDir = buildConsole(repoRoot);
  const destination = join(target, 'console');
  if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  writeFileSync(
    join(destination, 'main.js'),
    readFileSync(join(consoleDir, 'dist', 'main.js')),
  );
  copyTree(join(consoleDir, 'web', 'dist'), join(destination, 'web', 'dist'));
  writeFileSync(
    join(destination, 'package.json'),
    readFileSync(join(consoleDir, 'package.json')),
  );
}

function renderAgent(profilePath) {
  const profile = parseYaml(readFileSync(profilePath, 'utf8'));
  const agent = profile['agent'];
  const prompt = readFileSync(
    join(ROOT, 'runtime', 'prompts', `${agent['id']}.md`),
    'utf8',
  );
  const description = agent['name'] ?? agent['id'];
  // 默认工具集只有读+写，避免代理获得未声明的能力。若某个 profile 的技能
  // 需要更多工具（如 Glob/Grep），必须在该 profile 中显式声明 `tools`，
  // 不能依赖这里的默认值。义务 ID、排序、去重与哈希由工具平面计算，
  // 代理（包括独立评审员）不需要哈希工具。
  const rawTools = agent['tools'] || ['Read', 'Write'];
  const toolsLine = Array.isArray(rawTools)
    ? rawTools.join(', ')
    : String(rawTools);
  return (
    '---\n' +
    `name: ${agent['id']}\n` +
    `description: ${description}\n` +
    `tools: ${toolsLine}\n` +
    '---\n\n' +
    `${prompt}\n`
  );
}

/** 把 tools/atd 下的入口打成目标包内的单文件脚本。 */
async function buildAtdEntry(entryName, target) {
  const outfile = join(target, 'tools', 'atd', `${entryName}.js`);
  mkdirSync(dirname(outfile), { recursive: true });
  await esbuild({
    entryPoints: [join(ROOT, 'tools', 'atd', `${entryName}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    banner: {
      js:
        "import { createRequire as __createRequire } from 'node:module'; " +
        'const require = __createRequire(import.meta.url);',
    },
    outfile,
  });
  return outfile;
}

/** 打包 CLI、pre-tool-use 路径钩子与 stop 决策等待钩子。 */
async function buildAtdTools(target) {
  const outputs = [];
  for (const entryName of ['cli', 'hook_guard', 'stop_guard']) {
    outputs.push(await buildAtdEntry(entryName, target));
  }
  return outputs;
}

async function buildClaudeCode(repoRoot, distDir, versions) {
  const target = join(distDir, 'claude-code');
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, '.claude-plugin'), { recursive: true });

  const manifest = {
    name: PLUGIN_NAME,
    version: versions['adapter_claude_code'] ?? '0.1.0',
    description: 'ATD QA 测试 agent harness：从需求与变更到可执行、可评审的测试资产（M6）。',
    author: { name: 'ATD Engine' },
  };
  writeFileSync(
    join(target, '.claude-plugin', 'plugin.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );

  copyTree(
    join(repoRoot, 'packaging', 'claude-code', 'commands'),
    join(target, 'commands'),
  );
  copyTree(
    join(repoRoot, 'packaging', 'claude-code', 'hooks'),
    join(target, 'hooks'),
  );

  const agentsDir = join(target, 'agents');
  mkdirSync(agentsDir, { recursive: true });
  const profiles = readdirSync(join(repoRoot, 'runtime', 'profiles'))
    .filter((name) => name.endsWith('.agent.yaml'))
    .sort();
  for (const name of profiles) {
    const agentName = name.slice(0, -'.agent.yaml'.length);
    writeFileSync(
      join(agentsDir, `${agentName}.md`),
      renderAgent(join(repoRoot, 'runtime', 'profiles', name)),
      'utf8',
    );
  }

  for (const relativePath of COPY_DIRS) {
    copyTree(join(repoRoot, relativePath), join(target, relativePath));
  }

  await buildAtdTools(target);
  copyConsole(repoRoot, target);
  return target;
}

async function buildDsh(repoRoot, distDir, versions) {
  const target = join(distDir, 'dsh');
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  for (const entry of [
    'index.js',
    'workflow-tool.js',
    'lib',
    'workflows',
    'cordis.patch.yml',
    'README.md',
    'OPEN-QUESTIONS.md',
  ]) {
    const source = join(repoRoot, 'packaging', 'dsh', entry);
    const destination = join(target, entry);
    if (existsSync(source) && statSync(source).isDirectory()) {
      copyTree(source, destination);
    } else if (existsSync(source)) {
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, readFileSync(source));
    }
  }

  const packageJson = JSON.parse(
    readFileSync(join(repoRoot, 'packaging', 'dsh', 'package.json'), 'utf8'),
  );
  packageJson['version'] =
    versions['adapter_dsh'] ?? '0.0.0-candidate';
  writeFileSync(
    join(target, 'package.json'),
    JSON.stringify(packageJson, null, 2) + '\n',
    'utf8',
  );

  for (const relativePath of [
    ...COPY_DIRS,
    'runtime/prompts',
    'templates',
  ]) {
    copyTree(join(repoRoot, relativePath), join(target, relativePath));
  }

  const helpers = await loadAtdHelpers();
  for (const dagName of ['first-design', 'change']) {
    helpers.writeDshWorkflow(
      join(repoRoot, 'orchestration', 'dag', `${dagName}.yaml`),
      join(target, 'workflows', `${dagName}.candidate.yaml`),
    );
  }

  await buildAtdTools(target);
  copyConsole(repoRoot, target);
  return target;
}

function parseArgs(argv) {
  const args = { target: 'all', out: 'dist', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      args.help = true;
    } else if (flag === '--target') {
      args.target = argv[index + 1];
      index += 1;
    } else if (flag.startsWith('--target=')) {
      args.target = flag.slice('--target='.length);
    } else if (flag === '--out') {
      args.out = argv[index + 1];
      index += 1;
    } else if (flag.startsWith('--out=')) {
      args.out = flag.slice('--out='.length);
    } else {
      throw new Error(`unrecognized arguments: ${flag}`);
    }
  }
  if (!['claude-code', 'dsh', 'all'].includes(args.target)) {
    throw new Error(
      `argument --target: invalid choice: '${args.target}'` +
        " (choose from 'claude-code', 'dsh', 'all')",
    );
  }
  return args;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log('usage: build.mjs [--target {claude-code,dsh,all}] [--out OUT]');
    return 0;
  }

  const { loadVersions } = await loadAtdHelpers();
  const versions = loadVersions(ROOT);
  const distDir = resolve(args.out);

  if (args.target === 'claude-code' || args.target === 'all') {
    const built = await buildClaudeCode(ROOT, distDir, versions);
    console.log(`built: ${built}`);
  }
  if (args.target === 'dsh' || args.target === 'all') {
    const built = await buildDsh(ROOT, distDir, versions);
    console.log(`built: ${built}`);
  }
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
