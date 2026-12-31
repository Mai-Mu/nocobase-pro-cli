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
  authFrom?: string;
  authUserId?: string;
  // 只在执行命令时记录登录来源的版本，不写入配置文件。
  authRev?: string;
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
  // 菜单、表前缀和模式只约束操作。仅在首次调整旧版范围时就地迁移加密凭据。
  if (old && old.alias === alias && sameInstance(old, result)) {
    if (old.authFrom) {
      result.authFrom = old.authFrom;
      result.authUserId = old.authUserId;
    } else if (old.secret) {
      result.secret =
        !old.secret.startsWith('v2:') && scope(old) !== scope(result)
          ? protect(result, protect(old, old.secret, true))
          : old.secret;
    }
  }
  return result;
}
// 保持操作指纹的历史格式，旧备份、预览和不同别名仍各自隔离。
export function scope(p: Profile) {
  return sha(JSON.stringify([p.alias, p.url, p.api, p.app, p.role, p.mode, p.root, p.prefix]));
}
function instance(p: Profile) {
  return [p.url, p.api, p.app, p.role];
}
export function sameInstance(a: Profile, b: Profile) {
  return JSON.stringify(instance(a)) === JSON.stringify(instance(b));
}
const variable = (alias: string) => 'ORCHISKY_TOKEN_' + alias.replaceAll('-', '_').toUpperCase();
export const tokenVar = (p: Profile) => variable(p.alias);
export const loginVariable = (p: Profile) => variable(p.authFrom || p.alias);

// 只提示可能的独立登录，不按地址自动选择账号，也不解密或发送候选凭据。
function candidates(p: Profile, s: Settings) {
  if (p.authFrom || p.secret || process.env[tokenVar(p)]) return [];
  return Object.values(s.profiles)
    .filter(
      (q) =>
        q.alias !== p.alias && !q.authFrom && sameInstance(p, q) && (q.secret || process.env[tokenVar(q)]),
    )
    .map((q) => q.alias);
}
export function linkHint(p: Profile) {
  const names = candidates(p, load());
  if (!names.length) return '';
  const example = names.length === 1 ? names[0] : '<主别名>';
  return (
    '同一实例已有凭据来源 ' +
    names.join('、') +
    '。确认同一账号后可预览 orchisky env link --env ' +
    example +
    ' --aliases ' +
    p.alias +
    ' --dry-run。'
  );
}

function source(p: Profile, s: Settings) {
  if (!p.authFrom) return p;
  const owner = s.profiles[ident(p.authFrom, '登录来源')];
  ensure(
    owner &&
      owner.alias === p.authFrom &&
      !owner.authFrom &&
      !p.secret &&
      typeof p.authUserId === 'string' &&
      p.authUserId &&
      sameInstance(p, owner),
    '登录来源与目标环境不匹配，请检查 env show',
  );
  return owner;
}
export function describe(p: Profile, s?: Settings) {
  const owner = p.authFrom ? source(p, s ?? load()) : p;
  const { alias, label, url, api, app, role, mode, root, prefix, authFrom, authUserId } = p;
  const loginCandidates = s ? candidates(p, s) : [];
  return {
    alias,
    label,
    url,
    api,
    app,
    role,
    mode,
    root,
    prefix,
    authFrom,
    authUserId,
    ...(loginCandidates.length ? { loginCandidates } : {}),
    transport: p.url.startsWith('http:') ? 'HTTP 明文' : 'HTTPS',
    auth:
      authFrom && process.env[tokenVar(p)]
        ? '凭据来源冲突'
        : process.env[tokenVar(owner)]
          ? '环境变量'
          : owner.secret
            ? '本机加密'
            : '未登录',
  };
}
export function getProfile(o: Opt, write = false, s = load()) {
  if (write) ensure(o.env, '写入必须显式指定 --env');
  const key = o.env || s.current;
  ensure(key, '请通过 --env 指定目标环境');
  const p = s.profiles[ident(key)];
  ensure(p && p.alias === key, '未登记该环境');
  const clean = configOf({ ...p, env: key });
  ensure(scope(p) === scope(clean), '环境配置格式不合法');
  if (write) ensure(p.mode === 'sandbox', '只读环境禁止写入');
  return Object.freeze({ ...p, authRev: p.authFrom ? source(p, s).rev : undefined });
}
// 已有父分组的限制不能被命令行放宽。未设默认分组时，只绑定这次明确给出的直接父菜单。
const onePageProfiles = new WeakMap<Profile, Profile>();
export function pageProfile(p: Profile, root?: string) {
  if (root === undefined) return p;
  ensure(/^[1-9]\d*$/.test(root) && Number.isSafeInteger(Number(root)), '--root 需要有效父菜单 ID');
  ensure(!p.root || p.root === root, '--root 与环境允许的父菜单不同');
  if (p.root) return p;
  const scoped = Object.freeze({ ...p, root });
  onePageProfiles.set(scoped, p);
  return scoped;
}
export function unchanged(p: Profile, s = load()) {
  p = onePageProfiles.get(p) ?? p;
  const match = s.profiles[p.alias];
  ensure(
    match &&
      match.rev === p.rev &&
      scope(match) === scope(p) &&
      match.authFrom === p.authFrom &&
      match.authUserId === p.authUserId &&
      (!p.authFrom || source(match, s).rev === p.authRev),
    '执行期间环境配置已改变，已停止',
  );
}
function detach(p: Profile) {
  delete p.authFrom;
  delete p.authUserId;
  p.rev = randomUUID();
}
function dependents(s: Settings, alias: string) {
  return Object.values(s.profiles).filter((p) => p.authFrom === alias);
}
function detachDependents(s: Settings, alias: string) {
  const linked = dependents(s, alias);
  for (const p of linked) detach(p);
  return linked.length ? { detached: linked.map((p) => p.alias) } : {};
}
// 关联只保存来源别名和已核验的账号 ID，不复制密文。整组检查通过后一次写入。
export function linkProfiles(owner: Profile, targets: Profile[], userId: string, preview: boolean) {
  const update = (s: Settings) => {
    unchanged(owner, s);
    ensure(!owner.authFrom && userId, '请指定独立登录的来源别名');
    const linked: string[] = [];
    const replaces: string[] = [];
    for (const target of targets) {
      unchanged(target, s);
      ensure(target.alias !== owner.alias && sameInstance(owner, target), '只能关联同一实例的其他别名');
      ensure(!process.env[tokenVar(target)], '请先清除本进程的 ' + tokenVar(target));
      if (target.authFrom) {
        ensure(
          target.authFrom === owner.alias && target.authUserId === userId,
          '已有其他登录关联，请先核对账号',
        );
        continue;
      }
      ensure(!dependents(s, target.alias).length, target.alias + ' 已是其他别名的登录来源，不能多级关联');
      const current = s.profiles[target.alias];
      if (current.secret) replaces.push(target.alias);
      delete current.secret;
      current.authFrom = owner.alias;
      current.authUserId = userId;
      current.rev = randomUUID();
      linked.push(target.alias);
    }
    return {
      status: !linked.length ? 'unchanged' : preview ? 'preview' : 'linked',
      authFrom: owner.alias,
      authUserId: userId,
      linked,
      replaces,
    };
  };
  return preview ? update(load()) : change(update);
}
export function manage(cmd: string, o: Opt) {
  if (cmd === 'env list') {
    const s = load();
    return Object.values(s.profiles).map((p) => ({ ...describe(p, s), defaultRead: s.current === p.alias }));
  }
  if (cmd === 'env show') {
    const s = load();
    return describe(getProfile(o, false, s), s);
  }
  const alias = ident(o.env, '--env');
  return change((s) => {
    const prev = s.profiles[alias];
    if (cmd === 'env add') {
      ensure(!prev, '别名已存在');
      return describe((s.profiles[alias] = configOf(o)), s);
    }
    ensure(prev, '未登记该环境');
    if (cmd === 'env update') {
      const next = configOf(o, prev);
      const changed = !sameInstance(prev, next);
      ensure(!changed || !process.env[tokenVar(prev)], '更换连接或角色前请清除本进程的 ' + tokenVar(prev));
      s.profiles[alias] = next;
      return { ...describe(next, s), ...(changed ? detachDependents(s, alias) : {}) };
    }
    if (cmd === 'env use') {
      s.current = alias;
      return { defaultRead: alias };
    }
    if (cmd === 'env logout') {
      delete prev.secret;
      detach(prev);
      return describe(prev);
    }
    if (cmd === 'env remove') {
      delete s.profiles[alias];
      if (s.current === alias) delete s.current;
      return { removed: alias, ...detachDependents(s, alias) };
    }
    throw Error('未知环境操作');
  });
}
// 0.1.5 及更早版本用操作指纹作为 DPAPI 的附加熵。新凭据绑定登录别名和实例。
export function protect(p: Profile, input: string, decrypt = false) {
  ensure(process.platform === 'win32', '此平台请用独立环境变量 ' + tokenVar(p) + ' 注入短期 Token');
  const legacy = decrypt && !input.startsWith('v2:');
  const entropy = legacy ? scope(p) : sha(JSON.stringify(['login-v2', p.alias, ...instance(p)]));
  const setup =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$s=[Console]::In.ReadToEnd();$e=[Text.Encoding]::UTF8.GetBytes('" +
    entropy +
    "');";
  const code = decrypt
    ? "[Console]::Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s),$e,'CurrentUser')))"
    : "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($s),$e,'CurrentUser')))";
  const res = spawnSync(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', setup + code],
    {
      input: decrypt && !legacy ? input.slice(3) : input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 12000,
    },
  );
  ensure(
    res.status === 0 && res.stdout,
    'Windows 凭据保护失败，请使用原 Windows 用户，或用 env login --env ' + p.alias + ' --force 重新登录',
  );
  return decrypt ? res.stdout : 'v2:' + res.stdout;
}
export function stored(p: Profile) {
  let owner = p;
  if (p.authFrom) {
    const s = load();
    unchanged(p, s);
    owner = source(p, s);
    ensure(!process.env[tokenVar(p)], '已关联登录，请先清除本进程的 ' + tokenVar(p));
  }
  const t = process.env[tokenVar(owner)] || (owner.secret ? protect(owner, owner.secret, true) : '');
  if (!t)
    throw Error(
      '尚未登录。' +
        linkHint(p) +
        '独立登录请运行 orchisky env login --env ' +
        owner.alias +
        ' 或设置 ' +
        tokenVar(owner),
    );
  return t;
}
export function saveSession(p: Profile, token: string) {
  ensure(!p.authFrom, '请在登录来源别名下登录');
  const sealed = protect(p, token);
  return change((s) => {
    unchanged(p, s);
    const saved = s.profiles[p.alias];
    saved.secret = sealed;
    saved.rev = randomUUID();
    return describe(saved);
  });
}
