import { createInterface } from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import {
  type Profile,
  type Opt,
  csv,
  describe,
  ensure,
  getProfile,
  linkHint,
  linkProfiles,
  sameInstance,
  saveSession,
  stored,
  tokenVar,
} from './config.js';
import { Api, ApiError } from './http.js';

async function secret(prompt: string) {
  ensure(stdin.isTTY, '需要交互式终端，也可用 --token-stdin 通过管道提供令牌');
  const raw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  stderr.write(prompt);
  try {
    return await new Promise<string>((resolve, reject) => {
      let s = '';
      function stop() {
        stdin.off('data', listen);
      }
      function listen(b: Buffer) {
        for (const c of b.toString('utf8')) {
          if (c === '\x03' || c === '\x1b') {
            stop();
            reject(Error('已取消登录'));
            return;
          }
          if (c === '\r' || c === '\n') {
            stop();
            resolve(s);
            return;
          }
          if (c === '\x7f' || c === '\b') {
            s = s.slice(0, -1);
            continue;
          }
          if (c >= ' ') s += c;
        }
      }
      stdin.on('data', listen);
    });
  } finally {
    stdin.setRawMode(raw);
    stdin.pause();
    stderr.write('\n');
  }
}
// 仅访问经过显式指定、地址和角色完全一致的配置。不同账号不能合并。
export async function link(o: Opt) {
  const owner = getProfile(o);
  ensure(!owner.authFrom, '请直接指定登录来源 ' + owner.authFrom);
  const targets = csv(o.aliases).map((env) => getProfile({ env }));
  for (const p of targets) {
    ensure(p.alias !== owner.alias, '不能关联自身');
    ensure(sameInstance(p, owner), p.alias + ' 的地址、API 路径、子应用或角色不一致');
    ensure(!process.env[tokenVar(p)], '请先清除本进程的 ' + tokenVar(p));
    ensure(!p.authFrom || p.authFrom === owner.alias, p.alias + ' 已关联其他登录来源');
  }
  const account = async (p: Profile) => {
    const result = await new Api(p, stored(p)).check();
    ensure('userId' in result && result.userId, '无法核验登录账号');
    return result.userId;
  };
  const userId = await account(owner);
  for (const p of targets) {
    if (!p.secret) continue;
    try {
      ensure((await account(p)) === userId, p.alias + ' 使用不同账号，不能合并登录');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401)
        throw new ApiError(
          401,
          e.action,
          p.alias + ' 旧登录已失效。确认不再使用后，可先 env logout --env ' + p.alias + ' 再关联',
        );
      throw e;
    }
  }
  return linkProfiles(owner, targets, userId, !!o['dry-run']);
}

export async function login(p: Profile, o: Opt) {
  const current = describe(p);
  if (!o.force && !o['token-stdin'] && current.auth !== '未登录') {
    try {
      const verified = await new Api(p, stored(p)).check();
      if (!o.json) stderr.write('已有登录有效，已直接复用。\n');
      return { ...current, ...verified, reused: true };
    } catch (error) {
      // 只有本别名的本机凭据明确失效，才进入交互式登录。权限、网络问题不换账号。
      if (
        !(error instanceof ApiError && error.status === 401) ||
        p.authFrom ||
        process.env[tokenVar(p)] ||
        !stdin.isTTY
      )
        throw error;
    }
  }
  ensure(!p.authFrom, '请在登录来源执行 orchisky env login --env ' + p.authFrom);
  if (!o.force && !o['token-stdin'] && current.auth === '未登录') {
    const hint = linkHint(p);
    if (hint) {
      ensure(stdin.isTTY, hint + '独立登录请使用交互式终端。');
      stderr.write(hint + '如需独立账号，请继续登录。\n');
    }
  }
  ensure(!process.env[tokenVar(p)], '本进程已有临时凭据，先取消对应的环境变量');
  ensure(process.platform === 'win32', '请使用环境变量 ' + tokenVar(p) + ' 注入临时令牌');
  const http = p.url.startsWith('http:') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(p.url);
  stderr.write('目标 ' + p.alias + '  ' + p.url + p.api + '  应用 ' + p.app + '\n');
  if (http) stderr.write('注意，HTTP 在网络上传输明文。优先使用 HTTPS 或可信网络。\n');
  await new Api(p).check(true);
  let token = '';
  if (o['token-stdin']) {
    ensure(!stdin.isTTY, '请用标准输入管道传入 Token');
    ensure(!http || o['allow-http'], 'HTTP 登录需要 --allow-http');
    for await (const b of stdin) {
      token += b;
      ensure(token.length < 32768, '令牌太长');
    }
  } else {
    ensure(stdin.isTTY, '请在本机终端运行登录命令');
    const rl = createInterface({ input: stdin, output: stderr });
    let account = '';
    try {
      if (http && !o['allow-http'])
        ensure(
          (
            await rl.question(
              '第 1 步  核对地址。如接受 HTTP 明文传输，请输入 ' +
                p.alias +
                ' 并按回车。只按回车取消登录。\n> ',
            )
          ).trim() === p.alias,
          '已取消登录',
        );
      account = (await rl.question('输入系统登录账号后按回车。已有 Postman Token 可直接按回车。\n> ')).trim();
    } finally {
      rl.close();
    }
    const input = await secret(
      account
        ? '输入密码后按回车。屏幕不会显示任何字符。\n> '
        : '粘贴 Postman Token 或 API 密钥并按回车。屏幕不会显示任何字符。\n> ',
    );
    token = account ? await new Api(p).signIn(account, input) : input;
  }
  token = token.trim().replace(/^Bearer\s+/i, '');
  ensure(/^[!-~]+$/.test(token), '令牌为空或格式错误');
  const verified = await new Api(p, token).check();
  const result = { ...saveSession(p, token), ...verified, reused: false };
  if (!o.json) stderr.write('登录成功，已在本机加密保存 Token，可以关闭此窗口。\n');
  return result;
}
