#!/usr/bin/env node
import { describe, getProfile, manage, stored, pageProfile, type Opt } from './config.js';
import { parse, isWrite } from './args.js';
import { Api, ApiError } from './http.js';
import { link, login } from './login.js';
import { run } from './operations.js';
import { setup, version } from './setup.js';

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--version') {
    console.log(version);
    return;
  }
  const { cmd, help, o } = parse(process.argv.slice(2));
  if (help) {
    console.log(help);
    return;
  }
  const print = (value: unknown) => console.log(JSON.stringify(value, null, o.json ? 0 : 2));
  if (cmd === 'setup') {
    const result = setup(o);
    print(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'env link') {
    print(await link(o));
    return;
  }
  if (cmd.startsWith('env ') && !['env login', 'env check'].includes(cmd)) {
    print(manage(cmd, o));
    return;
  }
  const p = getProfile(o, isWrite(cmd) && !o['dry-run']);
  if (cmd === 'env login') {
    print(await login(p, o));
    return;
  }
  const target = pageProfile(p, o.root);
  const api = new Api(target, o.public ? '' : stored(p));
  const context = { environment: describe(target) };
  if (cmd === 'env check') {
    const status = await api.check(!!o.public);
    const plugins = o.public
      ? undefined
      : o.plugins
        ? await api.plugins(true)
        : await api.plugins().catch(() => null);
    print({ ...context, ...status, plugins });
    return;
  }
  const identity = await api.check();
  print({ ...context, ...identity, command: cmd, result: await run(api, cmd, o) });
}
main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : '操作失败';
  const safe = message.replace(/eyJ[\w.-]{14,}/g, '[已隐藏]').replace(/Bearer\s+\S+/gi, '[已隐藏]');
  const error = { ok: false, error: safe, status: e instanceof ApiError ? e.status : undefined };
  console.error(process.argv.includes('--json') ? JSON.stringify(error) : safe);
  process.exitCode = 1;
});
