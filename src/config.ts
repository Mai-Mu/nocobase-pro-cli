import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
  unlinkSync,
  existsSync,
} from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

export type Opt = Record<string, string>;
export type Obj = Record<string, any>;
export const home = resolve(process.env.ORCHISKY_HOME || join(homedir(), '.nocobase-pro-cli'));
const statePath = join(home, 'environments.json');
export function ensure(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
export function ident(value: string, what = '标识') {
  ensure(
    typeof value === 'string' &&
      /^[a-zA-Z0-9_][\w-]{0,100}$/.test(value) &&
      !Object.hasOwn(Object.prototype, value) &&
      value !== '__proto__',
    what + ' 无效',
  );
  return value;
}
export function csv(s: string) {
  const names = s.split(',').map((x) => ident(x.trim(), '字段名'));
  ensure(new Set(names).size === names.length, '字段名重复');
  return names;
}
export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export function stable(obj: any): string {
  return JSON.stringify(obj, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
export function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''), (key, v) => {
      ensure(!['__proto__', 'prototype', 'constructor'].includes(key), '不支持的键');
      return v;
    });
  } catch {
    throw Error('无法读取 JSON，请检查文件内容与权限');
  }
}
export type Profile = {
  alias: string;
  url: string;
  api: string;
  app: string;
  role: string;
  mode: 'readonly' | 'sandbox';
  label: string;
  rev: string;
  secret?: string;
  root?: string;
  prefix?: string;
};
type Settings = { profiles: Record<string, Profile>; current?: string };
export function load(): Settings {
  const config: Settings = existsSync(statePath) ? readJson(statePath) : { profiles: {} };
  ensure(
    config?.profiles && typeof config.profiles === 'object' && !Array.isArray(config.profiles),
    '环境文件损坏',
  );
  return config;
}
export function change<T>(cb: (s: Settings) => T) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = statePath + '.lock';
  let fd;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch {
    throw Error('环境配置正被使用或目录不可写，请检查后重试');
  }
  try {
    const s = load();
    const res = cb(s);
    const tmp = statePath + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, statePath);
    return res;
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
export function configOf(o: Opt, old?: Profile): Profile {
  const alias = ident(o.env, '环境别名');
  ensure(/^[a-z][a-z0-9-]{0,39}$/.test(alias), '环境别名请使用小写字母、数字和短横线');
  const raw = o.url ?? old?.url;
  ensure(raw, '需要 --url');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw Error('应用地址无效');
  }
  ensure(
    /^https?:$/.test(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      !/%2f|%5c/i.test(u.pathname),
    '请使用不含凭据或查询参数的应用根地址',
  );
  const url = u.href.replace(/\/+$/, '');
  const api = o.api ?? old?.api ?? '/api/';
  ensure(/^\/(?:[\w-]+\/)+$/.test(api), '--api 需要类似 /api/ 的同源路径');
  const mode = o.mode ?? old?.mode ?? 'readonly';
  ensure(mode === 'readonly' || mode === 'sandbox', '--mode 只能是 readonly 或 sandbox');
  const app = ident(o.app ?? old?.app ?? 'main', '子应用');
  const role = o.role ?? old?.role ?? '';
  if (role) ident(role, '角色');
  const root = o.root ?? old?.root;
  const prefix = o.prefix ?? old?.prefix;
  if (root) ensure(/^[1-9]\d*$/.test(root), '--root 需要父菜单 ID');
  if (prefix) ident(prefix, '表名前缀');
  const label = o.label ?? old?.label ?? alias;
  ensure(label.length <= 80 && !/[\x00-\x1f]/.test(label), '环境名称无效');
  const result: Profile = { alias, label, url, api, app, role, mode, root, prefix, rev: randomUUID() };
  // 更新连接、身份或写入范围会解除旧登录绑定。
  if (old && scope(old) === scope(result)) result.secret = old.secret;
  return result;
}
export function scope(p: Profile) {
  return sha(JSON.stringify([p.alias, p.url, p.api, p.app, p.role, p.mode, p.root, p.prefix]));
}
export const tokenVar = (p: Profile) => 'ORCHISKY_TOKEN_' + p.alias.replaceAll('-', '_').toUpperCase();
export function describe(p: Profile) {
  const { secret, rev, ...rest } = p;
  return {
    ...rest,
    transport: p.url.startsWith('http:') ? 'HTTP 明文' : 'HTTPS',
    auth: process.env[tokenVar(p)] ? '环境变量' : secret ? '本机加密' : '未登录',
  };
}
export function getProfile(o: Opt, write = false) {
  const s = load();
  if (write) ensure(o.env, '写入必须显式指定 --env');
  const key = o.env || s.current;
  ensure(key, '请通过 --env 指定目标环境');
  const p = s.profiles[ident(key)];
  ensure(p && p.alias === key, '未登记该环境');
  const clean = configOf({ ...p, env: key });
  ensure(scope(p) === scope(clean), '环境配置格式不合法');
  if (write) ensure(p.mode === 'sandbox', '只读环境禁止写入');
  return Object.freeze({ ...p });
}
export function unchanged(p: Profile) {
  const match = load().profiles[p.alias];
  ensure(match && match.rev === p.rev && scope(match) === scope(p), '执行期间环境配置已改变，已停止');
}
export function manage(cmd: string, o: Opt) {
  if (cmd === 'env list') {
    const s = load();
    return Object.values(s.profiles).map((p) => ({ ...describe(p), defaultRead: s.current === p.alias }));
  }
  if (cmd === 'env show') return describe(getProfile(o));
  const alias = ident(o.env, '--env');
  return change((s) => {
    const prev = s.profiles[alias];
    if (cmd === 'env add') {
      ensure(!prev, '别名已存在');
      return describe((s.profiles[alias] = configOf(o)));
    }
    ensure(prev, '未登记该环境');
    if (cmd === 'env update') return describe((s.profiles[alias] = configOf(o, prev)));
    if (cmd === 'env use') {
      s.current = alias;
      return { defaultRead: alias };
    }
    if (cmd === 'env logout') {
      delete prev.secret;
      prev.rev = randomUUID();
      return describe(prev);
    }
    if (cmd === 'env remove') {
      delete s.profiles[alias];
      if (s.current === alias) delete s.current;
      return { removed: alias };
    }
    throw Error('未知环境操作');
  });
}
// 使用当前 Windows 账户的 DPAPI，凭据只经匿名管道传递，熵绑定目标实例。
export function protect(p: Profile, input: string, decrypt = false) {
  ensure(process.platform === 'win32', '此平台请用独立环境变量 ' + tokenVar(p) + ' 注入短期 Token');
  const setup =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$s=[Console]::In.ReadToEnd();$e=[Text.Encoding]::UTF8.GetBytes('" +
    scope(p) +
    "');";
  const code = decrypt
    ? "[Console]::Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s),$e,'CurrentUser')))"
    : "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($s),$e,'CurrentUser')))";
  const res = spawnSync(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', setup + code],
    { input, encoding: 'utf8', windowsHide: true, timeout: 12000 },
  );
  ensure(res.status === 0 && res.stdout, 'Windows 凭据保护失败，请使用原 Windows 用户或重新登录');
  return res.stdout;
}
export function stored(p: Profile) {
  const t = process.env[tokenVar(p)] || (p.secret ? protect(p, p.secret, true) : '');
  ensure(t, '尚未登录。请运行 orchisky env login --env ' + p.alias + ' 或设置 ' + tokenVar(p));
  return t;
}
export function saveSession(p: Profile, token: string) {
  const sealed = protect(p, token);
  return change((s) => {
    unchanged(p);
    const saved = s.profiles[p.alias];
    saved.secret = sealed;
    saved.rev = randomUUID();
    return describe(saved);
  });
}
