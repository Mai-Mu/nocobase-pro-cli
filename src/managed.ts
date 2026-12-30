import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { ensure, sha } from './config.js';

export type Files = Record<string, string>;
type Target = { path: string; files: Files; kind: string } | { path: string; command: string };
const marker = '.orchisky-managed';
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function stamp(kind: string, files: Files) {
  const entries = Object.keys(files)
    .sort()
    .map((name) => [name, files[name]]);
  return 'orchisky:' + kind + ':' + sha(JSON.stringify(entries)) + '\n';
}

// 只替换本工具完整生成且未经本机修改的目录。永远不从用户提供的清单解析写入路径。
function inspect(target: Target) {
  const { path } = target;
  const item = stat(path);
  if (!item) return 'install';
  const conflict = '目标已存在且非本工具管理或有本地改动，已停止。请先核对并备份 ' + path;
  if ('command' in target) {
    ensure(item.isFile() && readFileSync(path, 'utf8') === target.command, conflict);
    return process.platform !== 'win32' && !(item.mode & 0o100) ? 'update' : 'unchanged';
  }
  ensure(item.isDirectory() && stat(join(path, marker))?.isFile(), conflict);
  const actual: Files = Object.create(null);
  function read(dir: string) {
    const items = readdirSync(join(path, dir), { withFileTypes: true });
    ensure(items.length, conflict);
    for (const entry of items) {
      const name = dir + entry.name;
      if (name === marker) continue;
      if (entry.isDirectory()) read(name + '/');
      else {
        ensure(entry.isFile(), conflict);
        actual[name] = readFileSync(join(path, name), 'utf8');
      }
    }
  }
  read('');
  const previous = readFileSync(join(path, marker), 'utf8');
  ensure(previous === stamp(target.kind, actual), conflict);
  return previous === stamp(target.kind, target.files) ? 'unchanged' : 'update';
}

function stage(target: Target, path: string) {
  if ('command' in target) return writeFileSync(path, target.command, { mode: 0o755, flag: 'wx' });
  for (const [name, value] of Object.entries(target.files)) {
    const file = join(path, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value, { flag: 'wx' });
  }
  writeFileSync(join(path, marker), stamp(target.kind, target.files), { flag: 'wx' });
}

// 先核对所有目标，再在各自的同级目录暂存。启动自检失败时按相反顺序恢复。
export function install(targets: Target[], preview: boolean, verify: () => void) {
  const plan = targets.map((target) => ({ path: target.path, action: inspect(target) }));
  if (preview) return plan;
  const pending: { path: string; dir: string; saved: boolean; placed: boolean }[] = [];
  try {
    for (const [i, target] of targets.entries()) {
      const { path, action } = plan[i];
      if (action === 'unchanged') continue;
      mkdirSync(dirname(path), { recursive: true });
      const dir = mkdtempSync(join(dirname(path), '.orchisky-'));
      const entry = { path, dir, saved: false, placed: false };
      pending.push(entry);
      stage(target, join(dir, 'new'));
      ensure(inspect(target) === action, '安装目标已变动，请重新检查 ' + path);
      if (action === 'update') {
        renameSync(path, join(dir, 'old'));
        entry.saved = true;
      }
      renameSync(join(dir, 'new'), path);
      entry.placed = true;
    }
    verify();
  } catch (error) {
    for (const entry of pending.reverse()) {
      if (entry.placed) renameSync(entry.path, join(entry.dir, 'new'));
      if (entry.saved) renameSync(join(entry.dir, 'old'), entry.path);
    }
    for (const { dir } of pending) rmSync(dir, { recursive: true, maxRetries: 3 });
    throw error;
  }
  for (const { dir } of pending) rmSync(dir, { recursive: true, maxRetries: 3 });
  return plan;
}
