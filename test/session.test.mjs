import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configOf, scope } from '../dist/config.js';
import { guardModel, guardParent } from '../dist/tree.js';

const windows = { skip: process.platform !== 'win32' };

// 每次命令用独立进程，配置目录和模拟账号均与本机已有环境隔离。
async function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'orchisky-login-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORCHISKY_/i.test(k)));
  env.ORCHISKY_HOME = home;
  const settings = join(home, 'environments.json');
  const profiles = () => JSON.parse(readFileSync(settings, 'utf8')).profiles;
  const requests = [];
  const server = createServer((req, res) => {
    const action = req.url.split('?')[0].split('/').at(-1);
    requests.push([req.method, action]);
    const send = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (action === 'app:getInfo') return send({ version: '1.7.20' });
    const auth = req.headers.authorization;
    if (auth === 'Bearer fixture-denied') return send({}, 403);
    if (!['Bearer fixture-1', 'Bearer fixture-1-new', 'Bearer fixture-2'].includes(auth))
      return send({}, 401);
    if (action === 'auth:check')
      return send({ id: auth === 'Bearer fixture-2' ? 2 : 1, roles: [{ name: 'staff' }] });
    if (action === 'pm:listEnabled') return send([]);
    if (action === 'desktopRoutes:list') return send([]);
    return send({}, 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const run = (text, input = '') =>
    new Promise((resolve, reject) => {
      const proc = execFile(
        process.execPath,
        ['dist/cli.js', ...text.split(' '), '--json'],
        { env, windowsHide: true, timeout: 30000 },
        (err, stdout, stderr) => {
          try {
            assert.doesNotMatch(stdout + stderr, /fixture-|v2:|"secret"|"authRev"/);
            if (err) return reject(Error(JSON.parse(stderr.trim().split('\n').at(-1)).error));
            resolve(JSON.parse(stdout));
          } catch (e) {
            reject(e);
          }
        },
      );
      proc.stdin.end(input);
    });
  const add = (name, args = '') => run(('env add --env ' + name + ' --url ' + url + ' ' + args).trim());
  return { env, settings, run, profiles, requests, url, add };
}

test('只改操作范围保留登录，备份指纹与菜单、表前缀仍按目标隔离', () => {
  const p = {
    ...configOf({ env: 'dev', url: 'https://example.org', root: '11', prefix: 'a_' }),
    secret: 'v2:mock',
  };
  const next = configOf({ env: 'dev', mode: 'sandbox', root: '22', prefix: 'b_' }, p);
  assert.equal(next.secret, p.secret);
  assert.notEqual(scope(p), scope(next));
  assert.throws(() => guardParent(next, '11'), /root/);
  assert.throws(() => guardModel(next, 'a_items'), /prefix/);
  guardParent(next, '22');
  guardModel(next, 'b_items');
  for (const diff of [
    { env: 'other' },
    { url: 'https://example.org/sub' },
    { api: '/service/' },
    { app: 'sub' },
    { role: 'staff' },
  ])
    assert.equal(configOf({ env: 'dev', ...diff }, p).secret, undefined);
});

test('同一实例的多个别名显式关联一次，复用登录且保留各自范围', async (t) => {
  const { env, add, run, profiles, requests } = await sandbox(t);
  env.ORCHISKY_TOKEN_DEV = 'fixture-1';
  await add('dev');
  await add('pages', '--mode sandbox --root 11 --prefix a_');
  await add('lists', '--mode sandbox --root 22 --prefix b_');
  await add('lookup');
  const cmd = 'env link --env dev --aliases pages,lists,lookup';
  assert.equal((await run('env login --env dev')).reused, true);
  assert.equal((await run('env show --env lists')).auth, '未登录');
  assert.deepEqual((await run('env show --env lists')).loginCandidates, ['dev']);
  await assert.rejects(run('env check --env lists'), /env link --env dev --aliases lists --dry-run/);
  const original = profiles();
  assert.equal((await run(cmd + ' --dry-run')).status, 'preview');
  assert.deepEqual(profiles(), original);
  assert.equal((await run(cmd)).status, 'linked');
  assert.equal((await run(cmd)).status, 'unchanged');
  const list = await run('env list');
  assert.deepEqual(
    list.slice(1).map((p) => [p.authFrom, p.root, p.prefix, p.mode]),
    [
      ['dev', '11', 'a_', 'sandbox'],
      ['dev', '22', 'b_', 'sandbox'],
      ['dev', undefined, undefined, 'readonly'],
    ],
  );
  for (const name of ['pages', 'lists', 'lookup']) {
    assert.equal((await run('env check --env ' + name)).userId, '1');
    assert.equal(profiles()[name].secret, undefined);
  }
  assert.equal((await run('env login --env pages')).reused, true);
  assert.equal((await run('env update --env lists --root 23 --prefix c_')).authFrom, 'dev');
  await assert.rejects(run('block add --env lookup --page demo --type table'), /只读/);
  await assert.rejects(run('group create --env pages --key test --parent 22 --title test --dry-run'), /root/);
  assert.equal((await run('page list --env lists --parent 23')).userId, '1');
  assert.ok(requests.every(([method]) => method === 'GET'));
  await run('env logout --env pages');
  assert.equal((await run('env show --env pages')).auth, '未登录');
  assert.equal((await run('env check --env dev')).userId, '1');
  await run('env remove --env dev');
  await add('dev');
  assert.equal((await run('env show --env lists')).auth, '未登录');
});

test('跨环境、子应用和角色一律拒绝，共享登录不允许换账号或覆盖临时凭据', async (t) => {
  const { env, add, run, profiles, requests, url } = await sandbox(t);
  env.ORCHISKY_TOKEN_DEV = 'fixture-1';
  await add('dev');
  await add('pages');
  await add('other', '--role staff');
  const link = 'env link --env dev --aliases pages,other';
  for (const option of ['--role staff', '--app sub', '--api /other/', '--url ' + url + '/unit']) {
    await run('env update --env other ' + option);
    await assert.rejects(run(link), /不一致/);
    assert.equal(profiles().pages.authFrom, undefined);
    await run('env remove --env other');
    await add('other');
  }
  await assert.rejects(run('env link --env dev --aliases dev'), /自身/);
  env.ORCHISKY_TOKEN_OTHER = 'fixture-2';
  await assert.rejects(run(link), /清除/);
  assert.equal(requests.length, 0);
  delete env.ORCHISKY_TOKEN_OTHER;
  await run(link);
  await assert.rejects(run('env link --env pages --aliases other'), /直接指定/);
  env.ORCHISKY_TOKEN_PAGES = 'fixture-2';
  await assert.rejects(run('env check --env pages'), /清除/);
  delete env.ORCHISKY_TOKEN_PAGES;
  const list = 'page list --env pages --parent 11';
  env.ORCHISKY_TOKEN_DEV = 'fixture-2';
  await assert.rejects(run(list), /账号已变更/);
  env.ORCHISKY_TOKEN_DEV = 'fixture-denied';
  await assert.rejects(run('env login --env pages'), /403/);
  env.ORCHISKY_TOKEN_DEV = 'fixture-expired';
  await assert.rejects(run(list), /401.*--env dev/);
  assert.ok(requests.every(([, action]) => ['app:getInfo', 'auth:check'].includes(action)));
  env.ORCHISKY_TOKEN_DEV = 'fixture-1-new';
  assert.equal((await run(list)).userId, '1');
  await assert.rejects(run('env update --env dev --app another'), /清除.*ORCHISKY_TOKEN_DEV/);
  assert.equal(profiles().pages.authFrom, 'dev');
  delete env.ORCHISKY_TOKEN_DEV;
  const changed = await run('env update --env dev --app another');
  assert.deepEqual(changed.detached, ['pages', 'other']);
  assert.equal((await run('env show --env pages')).auth, '未登录');
});

test('执行途中登录来源变化会阻止写入，未关联别名不受影响', async (t) => {
  const { env, add, run } = await sandbox(t);
  env.ORCHISKY_TOKEN_DEV = 'fixture-1';
  await add('dev');
  await add('pages', '--mode sandbox --root 11 --prefix a_');
  await add('independent');
  await run('env link --env dev --aliases pages');
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { getProfile, manage, unchanged } from './dist/config.js';
    const pages = getProfile({env:'pages'}, true);
    const other = getProfile({env:'independent'});
    manage('env update', {env:'dev', root:'12'});
    assert.throws(() => unchanged(pages), /环境配置已改变/);
    unchanged(other);
    unchanged(getProfile({env:'pages'}, true));
  `,
    ],
    { env, windowsHide: true },
  );
});

test('Windows 旧版凭据首次调整范围时迁移，旧会话、换号和退出均可核对', windows, async (t) => {
  const { add, run, settings, profiles, requests } = await sandbox(t);
  await add('dev');
  const original = profiles();
  const legacy = execFileSync(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Add-Type -AssemblyName System.Security; $e = [Text.Encoding]::UTF8.GetBytes('" +
        scope(original.dev) +
        "');" +
        "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()),$e,'CurrentUser')))",
    ],
    { input: 'fixture-1', encoding: 'utf8', windowsHide: true },
  );
  original.dev.secret = legacy;
  writeFileSync(settings, JSON.stringify({ profiles: original }));
  assert.equal((await run('env login --env dev')).reused, true);
  await run('env update --env dev --mode sandbox --root 11 --prefix a_');
  const migrated = profiles().dev.secret;
  assert.match(migrated, /^v2:/);
  await run('env update --env dev --root 22 --prefix b_ --mode readonly');
  assert.equal(profiles().dev.secret, migrated);
  assert.equal((await run('env check --env dev')).userId, '1');
  await add('pages');
  await add('lists');
  const login = 'env login --token-stdin --env ';
  await run(login + 'lists', 'fixture-2');
  const link = 'env link --env dev --aliases pages,lists';
  await assert.rejects(run(link), /不同账号/);
  assert.equal(profiles().pages.authFrom, undefined);
  assert.ok(profiles().lists.secret);
  await run(login + 'lists', 'fixture-1-new');
  const preview = await run(link + ' --dry-run');
  assert.deepEqual(preview.replaces, ['lists']);
  assert.ok(profiles().lists.secret);
  await run(link);
  assert.equal(profiles().lists.secret, undefined);
  assert.equal((await run('env login --env lists')).reused, true);
  await run('env logout --env dev');
  await assert.rejects(run('env check --env lists'), /尚未登录.*--env dev/);
  await run(login + 'dev', 'fixture-1-new');
  assert.equal((await run('env check --env pages')).userId, '1');
  assert.ok(requests.every(([method]) => method === 'GET'));
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /fixture-/);
});
