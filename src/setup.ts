import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensure, type Opt } from './config.js';
import { install, type Files } from './managed.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const win = process.platform === 'win32';
const skill = 'orchisky-builder';
const source = 'skills/' + skill + '/';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
export const version: string = JSON.parse(read('package.json')).version;

function bundle() {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'nocobase-pro-cli', version, type: 'module' }, null, 2) + '\n',
  };
  for (const dir of ['dist/', 'dist/pages/']) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.isFile() && /^[\w-]+\.c?js$/.test(entry.name))
        files[dir + entry.name] = read(dir + entry.name);
    }
  }
  for (const file of [
    'docs/操作手册.md',
    ...[
      'field',
      'material',
      'page',
      'partial-page',
      'readonly',
      'records/page',
      'records/sample',
      'records/linked',
      'schema/order',
      'schema/order-line',
      'schema/order-items',
      'workspace',
      'popups',
    ].map((name) => 'examples/' + name + '.json'),
    ...[
      'SKILL.md',
      'agents/openai.yaml',
      'references/pages.md',
      'references/tables.md',
      'references/records.md',
    ].map((name) => source + name),
  ])
    files[file] = read(file);
  return files;
}

function skillFiles(files: Files, entry: string, claude: boolean) {
  const result: Files = {};
  const call = claude ? '/orchisky-builder' : '$orchisky-builder';
  const command = "node '" + entry.replaceAll("'", win ? "''" : "'\\''") + "'";
  const instructions = [
    '用户通过 `' + call + '` 显式调用本技能。',
    '在任意项目直接运行 `' + command + '`，后面追加手册中 `orchisky` 后的参数。',
    '不要执行业务项目中的同名命令。手册的 `examples/` 相对于本技能目录，用户提供的文件按其实际路径解析。',
  ].join('');
  for (const [name, content] of Object.entries(files)) {
    if (name.startsWith('examples/')) result[name] = content;
    if (name.startsWith('docs/')) result[name] = content.replaceAll('../' + source, '../');
    if (name.startsWith(source + 'references/'))
      result[name.slice(source.length)] = content.replaceAll('../../../', '../');
  }
  let body = files[source + 'SKILL.md']
    .replace(/<!-- orchisky-command -->[\s\S]*?<!-- \/orchisky-command -->/, () => instructions)
    .replaceAll('../../docs/', 'docs/')
    .replaceAll('../../examples/', 'examples/');
  ensure(body.includes(instructions), '缺少 Skill 的命令入口');
  if (claude) {
    ensure(/^---\r?\n/.test(body), 'Claude Code Skill 缺少配置头');
    body = body.replace(/^---\r?\n/, '---\ndisable-model-invocation: true\n');
  } else {
    const yaml = files[source + 'agents/openai.yaml'];
    ensure(
      /^policy:\r?\n  allow_implicit_invocation: false\s*$/m.test(yaml),
      'Codex Skill 必须只允许手动调用',
    );
    result['agents/openai.yaml'] = yaml;
  }
  result['SKILL.md'] = body;
  return result;
}

function skillPath(claude: boolean) {
  const custom = claude ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
  ensure(!custom || isAbsolute(custom), 'Agent 的配置目录需要使用绝对路径');
  const target = join(custom || join(homedir(), claude ? '.claude' : '.codex'), 'skills', skill);
  if (!claude) {
    const shared = join(homedir(), '.agents', 'skills', skill);
    ensure(!relative(shared, target) || !existsSync(shared), '发现同名共享技能，请先核对 ' + shared);
  }
  return target;
}

function outside(parent: string, child: string) {
  const path = relative(parent, child);
  return isAbsolute(path) || path === '..' || path.startsWith('..' + sep);
}

function launcherPath() {
  const bin = join(homedir(), '.local', 'bin');
  const paths = (process.env.PATH || '').split(delimiter).filter(isAbsolute);
  const dirs = [bin];
  if (win && process.env.APPDATA && isAbsolute(process.env.APPDATA)) {
    const npm = join(process.env.APPDATA, 'npm');
    if (!outside(homedir(), npm)) dirs.push(npm);
  }
  if (!win) dirs.push(join(homedir(), 'bin'), join(homedir(), '.npm-global', 'bin'));
  const file = (dir: string) => join(dir, win ? 'orchisky.cmd' : 'orchisky');
  const included = (dir: string) => paths.some((p) => !relative(p, dir));
  const dir = dirs.find((d) => existsSync(file(d))) || dirs.find(included) || bin;
  const command = win
    ? '@echo off\r\nnode.exe "%USERPROFILE%\\.local\\share\\nocobase-pro-cli\\dist\\cli.js" %*\r\nexit /b %errorlevel%\r\n'
    : '#!/bin/sh\nexec node "$HOME/.local/share/nocobase-pro-cli/dist/cli.js" "$@"\n';
  return { path: file(dir), command, paths };
}

export function setup(o: Opt) {
  const agent = o.agent || (process.env.CLAUDECODE === '1' ? 'claude' : 'codex');
  ensure(['codex', 'claude', 'both', 'cli'].includes(agent), '--agent 请选择 codex、claude、both 或 cli');
  const app = join(homedir(), '.local', 'share', 'nocobase-pro-cli');
  const entry = join(app, 'dist', 'cli.js');
  const launcher = launcherPath();
  const files = bundle();
  const agents = ['codex', 'claude'].filter((name) => agent === name || agent === 'both');
  const skills = agents.map((name) => ({
    name,
    path: skillPath(name === 'claude'),
    invoke: (name === 'claude' ? '/' : '$') + skill,
    manualOnly: true,
  }));
  const targets = [
    { path: app, kind: 'cli', files },
    { path: launcher.path, command: launcher.command },
    ...skills.map(({ path, name }) => ({
      path,
      kind: name,
      files: skillFiles(files, entry, name === 'claude'),
    })),
  ];
  for (const [i, target] of targets.entries()) {
    for (const other of targets.slice(0, i)) {
      ensure(outside(target.path, other.path) && outside(other.path, target.path), '安装目录不能重叠');
    }
  }
  const verify = () => {
    const result = spawnSync(process.execPath, [entry, '--version'], {
      cwd: homedir(),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
    ensure(result.status === 0 && result.stdout.trim() === version, '已安装的 CLI 启动自检失败');
  };
  const plan = install(targets, !!(o.check || o['dry-run']), verify);
  const changed = plan.some((item) => item.action !== 'unchanged');
  const ok = !o.check || !changed;
  if (o.check && ok) verify();
  const names = win ? ['orchisky.ps1', 'orchisky.exe', 'orchisky.bat', 'orchisky.cmd'] : ['orchisky'];
  const first = launcher.paths.flatMap((dir) => names.map((name) => resolve(dir, name))).find(existsSync);
  const onPath = !!first && !relative(first, launcher.path);
  return {
    ok,
    version,
    agent,
    status: o['dry-run']
      ? 'preview'
      : !ok
        ? 'needs-setup'
        : o.check
          ? 'verified'
          : changed
            ? 'installed'
            : 'unchanged',
    entry,
    launcher: launcher.path,
    onPath,
    skills,
    plan,
    manual: join(app, 'docs', '操作手册.md'),
    next: !ok
      ? '请运行 npm run setup -- --agent ' + agent
      : o['dry-run']
        ? '去掉 --dry-run 执行安装。'
        : [
            ...(onPath
              ? []
              : ['当前 PATH 未优先找到此命令。请用 launcher 的完整路径，或用 node 运行 entry。']),
            ...(skills.length
              ? ['打开新会话，手动输入 ' + skills.map((s) => s.invoke).join(' 或 ') + '。']
              : []),
            '首次使用时再指定目标环境。安装不会登录或更改已有配置。',
          ].join(''),
  };
}
