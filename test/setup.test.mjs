import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { install } from '../dist/managed.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const win = process.platform === 'win32';
const read = (path) => readFileSync(path, 'utf8');
const version = JSON.parse(read(new URL('../package.json', import.meta.url))).version;

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'orchisky-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const home = join(root, '临时 用户');
  const cwd = join(root, '其他项目');
  mkdirSync(cwd);
  mkdirSync(home);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(ORCHISKY_|CODEX_|CLAUDE|HOME$|USERPROFILE$|APPDATA$|PATH$)/i.test(k),
    ),
  );
  const bin = join(home, '.local/bin');
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'),
    ORCHISKY_HOME: join(home, '.nocobase-pro-cli'),
    PATH: [
      bin,
      dirname(process.execPath),
      ...(win ? [join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin']),
    ].join(delimiter),
  });
  const run = (args, code = 0, file = process.execPath) => {
    const result = spawnSync(file, args, { env, cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr + result.stdout);
    return result.stdout.trim() || result.stderr.trim();
  };
  const setup = (args = [], code = 0, entry = cli) =>
    JSON.parse(run([entry, 'setup', '--json', ...args], code));
  return { home, cwd, env, bin, run, setup };
}

function checkLinks(root) {
  const files = readdirSync(root, { recursive: true });
  for (const path of files.filter((p) => p.endsWith('.md'))) {
    const from = join(root, path);
    for (const [, link] of read(from).matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(link)) continue;
      const [file] = link.split('#');
      const dest = file ? resolve(dirname(from), file) : from;
      assert.ok(!relative(root, dest).startsWith('..' + sep) && existsSync(dest), path + ' → ' + link);
    }
  }
}

test('一键构建从深层中文目录复制源码，依赖安装失败后清理临时目录', (t) => {
  const { home, env, run } = sandbox(t);
  const src = join(home, '中文 临时下载', '源码目录', 'nocobase-pro-cli');
  const files = [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'src/cli.ts',
    'src/template.cjs',
    'src/pages/read.ts',
    'docs/操作手册.md',
    'examples/records/page.json',
    'skills/orchisky-builder/agents/openai.yaml',
  ];
  for (const p of [...files, 'scripts/setup.mjs']) {
    mkdirSync(dirname(join(src, p)), { recursive: true });
    writeFileSync(join(src, p), read(new URL('../' + p, import.meta.url)));
  }
  const temp = join(home, '临时构建');
  mkdirSync(temp);
  env.TEMP = env.TMP = env.TMPDIR = temp;
  // 只检查交给 npm 的目录，模拟依赖获取失败。测试无需外网和本机缓存。
  env.npm_execpath = join(home, 'offline.mjs');
  writeFileSync(
    env.npm_execpath,
    [
      "import {existsSync} from 'node:fs';",
      "if (process.argv[2] !== 'ci' || !process.argv.includes('--ignore-scripts')) process.exit(2);",
      'if (!' + JSON.stringify(files) + '.every(f => existsSync(f))) process.exit(3);',
      'process.exit(31);',
    ].join('\n'),
  );
  run([join(src, 'scripts/setup.mjs'), '--agent', 'codex'], 31);
  assert.deepEqual(readdirSync(temp), []);
  assert.ok(!existsSync(join(home, '.local')));
});

test('setup 预览、自检和错误参数不落盘，也不读取登录配置', (t) => {
  const { setup, home, cwd } = sandbox(t);
  const preview = setup(['--dry-run']);
  assert.equal(preview.status, 'preview');
  assert.equal(preview.agent, 'codex');
  assert.equal(preview.skills[0].path, join(home, '.codex/skills/orchisky-builder'));
  assert.equal(setup(['--check'], 1).status, 'needs-setup');
  for (const args of [
    ['--agent', 'unknown'],
    ['--check', '--dry-run'],
    ['--env', 'lab-test'],
  ])
    assert.equal(setup(args, 1).ok, false);
  assert.deepEqual(readdirSync(home), []);
  assert.deepEqual(readdirSync(cwd), []);
});

test('setup 跨目录安装双端手动 Skill，手册与蓝图自包含，重复运行保留原配置', (t) => {
  const { setup, env, home, cwd, run } = sandbox(t);
  env.CODEX_HOME = join(home, 'codex 自定义');
  env.CLAUDE_CONFIG_DIR = join(home, 'claude 自定义');
  mkdirSync(env.ORCHISKY_HOME);
  const state = join(env.ORCHISKY_HOME, 'environments.json');
  writeFileSync(state, '既有配置，安装期间不得解析或重写');
  const args = ['--agent', 'both'];
  const result = setup(args);
  assert.equal(result.version, version);
  assert.equal(result.status, 'installed');
  assert.equal(result.onPath, true);
  assert.deepEqual(
    result.skills.map((s) => s.invoke),
    ['$orchisky-builder', '/orchisky-builder'],
  );
  assert.equal(run([result.entry, '--version']), version);
  assert.match(run([result.entry, '--help']), /orchisky env link/);
  assert.match(run([result.entry, 'setup', '--help']), /--check/);
  assert.equal(
    win
      ? run(['/d', '/c', 'orchisky.cmd --version'], 0, process.env.ComSpec)
      : run(['--version'], 0, 'orchisky'),
    version,
  );
  assert.equal(setup(args).status, 'unchanged');
  assert.equal(setup([...args, '--check'], 0, result.entry).status, 'verified');
  for (const { name, path, invoke } of result.skills) {
    const base = name === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
    assert.equal(path, join(base, 'skills/orchisky-builder'));
    const body = read(join(path, 'SKILL.md'));
    assert.ok(body.includes(invoke) && body.includes(result.entry));
    assert.ok(!body.includes('.\\orchisky.cmd'));
    checkLinks(path);
    for (const example of ['schema/order', 'schema/order-line', 'schema/order-items', 'workspace']) {
      const file = 'examples/' + example + '.json';
      const expected = read(new URL('../' + file, import.meta.url));
      assert.equal(read(join(path, file)), expected);
      assert.equal(read(resolve(dirname(result.entry), '..', file)), expected);
    }
    if (name === 'claude') {
      assert.match(body, /^---\r?\ndisable-model-invocation: true\r?\nname: orchisky-builder/);
      assert.ok(!existsSync(join(path, 'agents/openai.yaml')));
    } else {
      assert.match(
        read(join(path, 'agents/openai.yaml')),
        /^policy:\r?\n  allow_implicit_invocation: false\s*$/m,
      );
      assert.doesNotMatch(body, /disable-model-invocation/);
    }
  }
  assert.equal(read(state), '既有配置，安装期间不得解析或重写');
  assert.deepEqual(readdirSync(cwd), []);
});

test('缺少 PATH 时直接用绝对入口，纯 CLI 可离开源码目录再安装指定 Skill', (t) => {
  const { setup, home, env, run } = sandbox(t);
  env.PATH = dirname(process.execPath);
  const result = setup(['--agent', 'cli']);
  assert.equal(result.onPath, false);
  assert.deepEqual(result.skills, []);
  assert.deepEqual(JSON.parse(run([result.entry, 'env', 'list', '--json'])), []);
  assert.ok(!existsSync(join(home, '.codex')));
  env.CLAUDECODE = '1';
  const claude = setup([], 0, result.entry);
  assert.equal(claude.agent, 'claude');
  assert.equal(claude.skills[0].path, join(home, '.claude/skills/orchisky-builder'));
  assert.ok(read(join(claude.skills[0].path, 'SKILL.md')).includes(result.entry));
  assert.equal(setup(['--check'], 0, result.entry).ok, true);
});

test('安装前发现同名命令、手工 Skill 或重叠目录时保留原文件，不部分安装', (t) => {
  const { setup, home, env, bin } = sandbox(t);
  const preview = setup(['--agent', 'both', '--dry-run']);
  env.CLAUDE_CONFIG_DIR = env.CODEX_HOME = join(home, '同名');
  assert.match(setup(['--agent', 'both'], 1).error, /重叠/);
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const skill = preview.skills[1].path;
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '已有技能');
  assert.match(setup(['--agent', 'both'], 1).error, /本地改动/);
  assert.equal(read(join(skill, 'SKILL.md')), '已有技能');
  assert.ok(!existsSync(preview.entry) && !existsSync(preview.skills[0].path));
  mkdirSync(bin, { recursive: true });
  writeFileSync(preview.launcher, '已有命令');
  assert.match(setup([], 1).error, /本地改动/);
  assert.equal(read(preview.launcher), '已有命令');
  assert.ok(!existsSync(preview.entry));
});

test('已安装的 Skill 被本机编辑后不会被覆盖或误报为正常', (t) => {
  const { setup } = sandbox(t);
  const result = setup();
  const body = join(result.skills[0].path, 'SKILL.md');
  writeFileSync(body, '用户的修改');
  assert.equal(setup(['--check'], 1).ok, false);
  assert.equal(setup([], 1).ok, false);
  assert.equal(read(body), '用户的修改');
});

test('升级可替换旧版托管文件，启动自检失败回滚所有已写目标', (t) => {
  const { home } = sandbox(t);
  const path = join(home, 'app');
  const make = (content) => ({ kind: 'test', path, files: { 'a.txt': content } });
  install([make('old')], false, () => {});
  const second = { path: join(home, 'new'), command: 'test' };
  assert.throws(
    () =>
      install([make('new'), second], false, () => {
        throw Error('启动失败');
      }),
    /启动失败/,
  );
  assert.equal(read(join(path, 'a.txt')), 'old');
  assert.deepEqual(readdirSync(home), ['app']);
  assert.equal(install([make('new')], false, () => {})[0].action, 'update');
  assert.equal(read(join(path, 'a.txt')), 'new');
});
