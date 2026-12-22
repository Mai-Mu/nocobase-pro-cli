import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generate } from '../dist/factory.js';
import { Api } from '../dist/http.js';
import { configOf, protect, scope } from '../dist/config.js';
import { parse } from '../dist/args.js';
import { revision, uid, walk, byId, actionType } from '../dist/tree.js';
import { model, blue, fixture, target } from './fixtures.mjs';

test('识别不同部署的工艺文件组件，保留显式动作', () => {
  const node = { 'x-component': 'DemoProcessDocumentsAction' };
  assert.equal(actionType(node), 'processDocuments');
  assert.equal(actionType({ ...node, 'x-action': 'custom' }), 'custom');
  assert.equal(actionType({ 'x-component': 'OtherAction' }), undefined);
});
test('拒绝意外参数、错误环境、遗漏必要列和无效字段', () => {
  assert.throws(() => parse(['filter', 'add', '--block', 'a', '--page', 'p', '--field', 'f']), /env/);
  assert.throws(() => parse(['env', 'login', '--env', 'a', '--password', 'a']), /参数错误/);
  assert.throws(() => parse(['env', 'show', '--env', 'a', '--env', 'b']), /重复/);
  assert.throws(() => configOf({ env: 'b', url: 'https://hello:world@example.com' }));
  assert.throws(() => generate(model, { ...blue, import: ['code'] }));
  assert.throws(() => generate(model, { ...blue, filters: { category: 'includes' } }));
  assert.throws(() => generate(model, { ...blue, columns: { ...blue.columns, unknown: 150 } }));
});
test('Windows 加密凭据与实例绑定', { skip: process.platform !== 'win32' }, () => {
  const blob = protect(target, 'only-for-test');
  assert.notEqual(blob, 'only-for-test');
  assert.equal(protect(target, blob, true), 'only-for-test');
  const other = configOf({ env: 'test', url: 'https://example.org' }, target);
  assert.notEqual(scope(target), scope(other));
  assert.throws(() => protect(other, blob, true));
});
async function service(t, id) {
  const seed = fixture(true);
  const state = { schema: seed.schema, writes: 0, version: '1.7.20', root: 101, authorized: true };
  const token = 'fake-' + id;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      action = url.pathname.slice(5);
    const send = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (action === 'app:getInfo') return send({ version: state.version });
    if (action === 'auth:signIn') {
      let payload = '';
      for await (const bytes of req) payload += bytes;
      return send({
        token:
          req.headers['x-authenticator'] === 'basic' && JSON.parse(payload).account === 'local'
            ? token
            : undefined,
      });
    }
    if (!state.authorized || req.headers.authorization !== 'Bearer ' + token)
      return send({ message: 'private ' + token }, 401);
    if (action === 'auth:check') return send({ id, roles: [{ name: 'admin' }] });
    if (action === 'pm:listEnabled')
      return send([{ packageName: '@orchisky/plugin-high-performance-table' }]);
    if (action === 'collections:get') return send({ ...model, title: 'fixture-' + id });
    if (action === 'desktopRoutes:list') return send([{ ...seed.route, id: 1, parentId: state.root }]);
    if (action.startsWith('uiSchemas:getJsonSchema/')) return send(state.schema);
    if (action === 'uiSchemas:list') return send([]);
    if (req.method === 'POST') {
      state.writes++;
      let raw = '';
      for await (const buf of req) raw += buf;
      const target = byId(state.schema, action.split('/').at(-1));
      if (action.startsWith('uiSchemas:insertAdjacent/')) {
        const { name, ...value } = JSON.parse(raw);
        target.properties[name] = value;
        return send({});
      }
      if (action.startsWith('uiSchemas:remove/')) {
        for (const n of walk(state.schema))
          for (const [k, v] of Object.entries(n.properties || {})) if (v === target) delete n.properties[k];
        return send({});
      }
    }
    send(null, 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { state, token, url: 'http://127.0.0.1:' + server.address().port, seed };
}
test('两个独立服务的鉴权、隔离、只读限制、预览、冲突与恢复', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orchisky-cli-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const A = await service(t, 1),
    B = await service(t, 2);
  const env = { ...process.env, ORCHISKY_HOME: home, ORCHISKY_TOKEN_A: A.token, ORCHISKY_TOKEN_B: B.token };
  const run = async (cmd) => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['dist/cli.js', ...cmd.split(' '), '--json'],
        { env, windowsHide: true },
      );
      assert.ok(!stdout.includes('fake-'));
      return JSON.parse(stdout);
    } catch (e) {
      if (e.stderr) {
        assert.ok(!e.stderr.includes('fake-'));
        throw Error(JSON.parse(e.stderr).error);
      }
      throw e;
    }
  };
  const local = configOf({ url: A.url, env: 'a' });
  assert.equal(await new Api(local).signIn('local', 'fake-only'), A.token);
  await run('env add --env a --mode sandbox --root 101 --prefix t_ai_test_ --url ' + A.url);
  await run('env add --env b --url ' + B.url);
  await run('env use --env b');
  const read = 'collection inspect --name ' + blue.collection;
  const [a, b] = await Promise.all([run(read + ' --env a'), run(read)]);
  assert.equal(a.result.title, 'fixture-1');
  assert.equal(b.result.title, 'fixture-2');
  const page = uid(A.seed.schema),
    args = ' --page ' + page + ' --block ' + uid(A.seed.block) + ' --field brand --placement form';
  const add = 'filter add' + args + ' --env a';
  await assert.rejects(run('filter add' + args), /env/);
  await assert.rejects(run('filter add' + args + ' --env b'), /只读/);
  await assert.rejects(run('page inspect --env a --page ' + B.url + '/admin/' + page), /不一致/);
  A.state.root = 2;
  await assert.rejects(run(add), /root/);
  A.state.root = 101;
  const skip = (
    await run('filter add --env a --page ' + page + ' --block ' + uid(A.seed.block) + ' --field notFound')
  ).result;
  assert.equal(skip.status, 'skipped');
  assert.equal(skip.missing[0].item, 'notFound');
  const preview = (await run(add + ' --dry-run')).result;
  assert.equal(A.state.writes, 0);
  assert.equal(preview.status, 'preview');
  A.state.schema.title = 'manual';
  await assert.rejects(run(add + ' --expect ' + preview.before), /指纹/);
  delete A.state.schema.title;
  assert.equal(A.state.writes, 0);
  const done = (await run(add + ' --expect ' + preview.before)).result;
  assert.equal(done.status, 'verified');
  assert.equal(A.state.writes, 2);
  const log = (await run('page inspect --env a --page ' + page)).result.changeLog;
  assert.ok(log.hidden && log.last);
  assert.match(byId(A.state.schema, log.uid)['x-component-props'].content, /Codex修改：添加筛选项/);
  assert.equal((await run(add)).result.status, 'unchanged');
  assert.equal(A.state.writes, 2);
  assert.equal(B.state.writes, 0);
  assert.equal(revision(B.state.schema), preview.before);
  const restore = 'page restore --env a --page ' + page + ' --backup ' + done.backup;
  A.state.schema.title = 'other';
  await assert.rejects(run(restore), /页面已变化/);
  delete A.state.schema.title;
  assert.equal((await run(restore)).result.after, preview.before);
  assert.equal(revision(A.state.schema), revision(B.state.schema));
  assert.equal(A.state.writes, 4);
  const remove = 'block remove --page ' + page + ' --block ' + uid(A.seed.search);
  const pre = (await run(remove + ' --env a --dry-run')).result;
  await assert.rejects(run(remove + ' --env b --expect ' + pre.before), /只读/);
  A.state.schema.title = 'changed after preview';
  await assert.rejects(run(remove + ' --env a --expect ' + pre.before), /指纹/);
  delete A.state.schema.title;
  assert.equal(A.state.writes, 4);
  A.state.authorized = false;
  await assert.rejects(run(add), /401/);
  assert.equal((await run(read)).userId, '2');
  A.state.version = '2.0.1';
  await assert.rejects(run(add), /1\.7/);
  assert.equal(B.state.writes, 0);
  await run('env update --env b --label 示例');
  await run('env logout --env b');
  await run('env remove --env b');
  await assert.rejects(run(read), /env/);
  assert.equal((await run('env list')).length, 1);
});
