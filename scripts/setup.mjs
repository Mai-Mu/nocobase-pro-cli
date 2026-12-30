// 从干净的源码副本构建，不删除开发者的 node_modules，也不把旧 dist 带进安装目录。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 14)) {
  console.error('请先安装 Node.js 22.14 或更高版本及 npm。');
  process.exit(1);
}

function run(cwd, args, building = false) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    windowsHide: true,
    stdio: building ? ['ignore', 2, 2] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Object.assign(new Error(''), { exitCode: result.status || 1 });
}

// Windows 上 Node 24 的递归 cpSync 在部分深层中文路径会直接退出。
// 只复制常规构建输入，不跟随链接，也不复制项目配置、历史记录和已有编译结果。
function copyInputs(stage) {
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json'])
    copyFileSync(join(root, file), join(stage, file));
  for (const dir of ['src', 'docs', 'examples', 'skills']) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:ts|cjs|md|json|yaml)$/.test(entry.name)) continue;
      const from = join(entry.parentPath, entry.name);
      const to = join(stage, relative(root, from));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
  }
}

let stage;
try {
  if (existsSync(join(root, 'src/cli.ts'))) {
    if (!process.env.npm_execpath) throw Error('请在下载目录执行 npm run setup');
    stage = mkdtempSync(join(tmpdir(), 'orchisky-build-'));
    copyInputs(stage);
    run(
      stage,
      [
        process.env.npm_execpath,
        'ci',
        '--ignore-scripts',
        '--include=dev',
        '--prefer-offline',
        '--no-audit',
        '--no-fund',
      ],
      true,
    );
    run(stage, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], true);
  }
  run(stage || root, ['dist/cli.js', 'setup', ...process.argv.slice(2)]);
} catch (error) {
  if (error.message) console.error(error.message);
  process.exitCode = error.exitCode || 1;
} finally {
  if (stage) rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}
