import { createInterface } from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import { type Profile, type Opt, ensure, saveSession, tokenVar } from './config.js';
import { Api } from './http.js';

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
export async function login(p: Profile, o: Opt) {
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
  const result = { ...saveSession(p, token), ...verified };
  if (!o.json) stderr.write('登录成功，已在本机加密保存 Token，可以关闭此窗口。\n');
  return result;
}
