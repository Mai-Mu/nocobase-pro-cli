import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { compareCatalog, listCollections } from '../dist/catalog.js';
import { planCategories } from '../dist/categories.js';
import { parse, isWrite } from '../dist/args.js';
import { Api } from '../dist/http.js';
import { target } from './fixtures.mjs';

const stage = () => ({
  prefix: 't_',
  categories: [
    { id: '1', name: '旧组', inScope: 2, total: 2 },
    { id: '2', name: '共用', inScope: 1, total: 3 },
  ],
  collections: [
    { name: 't_a', hidden: false, categoryIds: ['1', '2'] },
    { name: 't_b', hidden: false, categoryIds: ['1'] },
    { name: 't_c', hidden: true, categoryIds: [] },
  ],
});
const plan = {
  groups: [
    { name: '第一组', from: { id: '1', name: '旧组' }, collections: ['t_b'] },
    { name: '第二组', collections: ['t_a'] },
  ],
};

test('分类命令限定参数、环境和预览，原始请求不能更新表属性', async () => {
  assert.equal(isWrite('collection list'), false);
  assert.equal(isWrite('collection categorize'), true);
  assert.throws(() => parse(['collection', 'categorize', '--file', 'f', '--dry-run']), /env/);
  for (const [name, key] of [
    ['categorize', '--file'],
    ['restore-categories', '--backup'],
  ]) {
    const args = ['collection', name, '--env', 'a', key, 'f'];
    assert.throws(() => parse(args), /expect/);
    assert.throws(() => parse([...args, '--confirm-schema', 't_a', '--dry-run']), /参数/);
  }
  const api = new Api(target);
  await assert.rejects(
    api.request('collections:update', { filterByTk: 't_ai_test_a' }, { category: [1] }),
    /不支持/,
  );
  await assert.rejects(api.request('collectionCategories:create', {}, { name: '分类' }), /不支持/);
});

test('表分类只调整清单内的归属，保留第三方标签；隐藏关联需要单独列明', () => {
  const [first, second] = planCategories(stage(), plan);
  assert.deepEqual(first.remove, ['t_a']);
  assert.equal(first.previous, '旧组');
  assert.deepEqual(second.add, ['t_a']);
  assert.deepEqual(first.add, []);
  const hidden = { groups: [{ name: '分类', collections: ['t_c'] }] };
  assert.throws(() => planCategories(stage(), hidden), /隐藏表/);
  assert.deepEqual(planCategories(stage(), { ...hidden, includeHidden: true })[0].add, ['t_c']);
  const already = stage();
  already.categories[0].name = '第一组';
  already.categories.push({ id: '3', name: '第二组', total: 1, inScope: 1 });
  already.collections[0].categoryIds = ['2', '3'];
  assert.deepEqual(planCategories(already, plan), []);
});

test('拒绝重名、越权、额外字段及对其他表有影响的分类改名', () => {
  const single = (collections, extra = {}) => ({ groups: [{ name: '分类', collections, ...extra }] });
  for (const [cfg, why] of [
    [single(['t_b', 't_b']), /同一张表/],
    [single(['other']), /前缀/],
    [single(['t_missing']), /不存在/],
    [single(['t_b'], { fields: [] }), /多余字段/],
    [single(['t_b'], { from: { id: 1, name: '旧组' } }), /未列入/],
    [single(['t_a', 't_b'], { from: { id: 2, name: '共用' } }), /范围外/],
    [single(['t_a', 't_b'], { from: { id: 1, name: '已过期' } }), /已变化/],
    [{ groups: [...plan.groups, plan.groups[0]] }, /分类重复/],
    [{ ...plan, includeHidden: 'true' }, /布尔值/],
  ])
    assert.throws(() => planCategories(stage(), cfg), why);
  const collision = stage();
  collision.categories.push({ id: '3', name: '第一组', total: 0, inScope: 0 });
  assert.throws(() => planCategories(collision, plan), /同名/);
});

test('批量取字段按前缀隔离，完整遍历超过一页的表并保留关联方向', async () => {
  const list = Array.from({ length: 107 }, (_, i) => ({
    name: 't_' + i,
    hidden: i === 2,
    category: [{ id: 2 }],
  }));
  let batches = 0;
  const api = {
    target: { prefix: 't_' },
    request: async (key, p) => {
      assert.equal(p.paginate, false);
      if (key === 'collectionCategories:list') return [{ id: 2, name: '示例' }];
      assert.equal(key, 'collections:list');
      if (!p.filter) return [...list, { name: 'tXa', category: [{ id: 2 }] }];
      const names = p.filter.name.$in;
      assert.ok(names.length <= 30 && names.every((n) => n.startsWith('t_')));
      batches++;
      return names.map((name) => ({
        name,
        fields: [{ name: 'ref', type: 'belongsToMany', target: 't_x', through: 't_mid' }],
      }));
    },
  };
  const r = await listCollections(api, { 'with-fields': 'true' });
  assert.equal(r.count, 107);
  assert.equal(r.categories[0].total, 108);
  assert.equal(r.categories[0].inScope, 107);
  assert.equal(batches, 4);
  assert.equal(r.collections[2].fields[0].through, 't_mid');
  await assert.rejects(listCollections(api, { prefix: 't' }), /超出/);
  const partial = { ...api, request: async (k, p) => (p.filter ? [] : api.request(k, p)) };
  await assert.rejects(listCollections(partial, { 'with-fields': 'true' }), /查询不完整/);
});

test('按明确表名和历史别名比对，同名近义不猜测且多命中待核实', () => {
  const data = stage();
  const expected = [
    { name: 't_a' },
    { name: 't_old', aliases: ['t_b'] },
    { name: 't_none', label: '待核对' },
  ];
  const v = compareCatalog(data, { expected });
  assert.deepEqual(v.counts, { exact: 1, alias: 1, notFound: 1, ambiguous: 0 });
  assert.deepEqual(v.unmapped, ['t_c']);
  assert.equal(
    compareCatalog(data, { expected: [{ name: 't_a', aliases: ['t_b'] }] }).rows[0].status,
    'ambiguous',
  );
  assert.throws(() => compareCatalog(data, { expected: [...expected, { name: 't_b' }] }), /重复/);
  assert.throws(() => compareCatalog(data, { expected: [{ name: 'other' }] }), /前缀/);
});

async function scenario(t) {
  const dir = mkdtempSync(join(tmpdir(), 'orchisky-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'groups.json');
  const write = (cfg) => writeFileSync(file, JSON.stringify(cfg));
  write(plan);
  const state = stage();
  const calls = [];
  const service = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      action = url.pathname.slice(5);
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (action === 'app:getInfo') return send({ version: '1.7.20' });
    if (action === 'auth:check') return send({ id: 1, roles: [{ name: 'admin' }] });
    if (action === 'collectionCategories:list')
      return send(state.categories.map(({ id, name }) => ({ id, name })));
    if (action === 'collections:list')
      return send(
        state.collections.map((c) => ({
          ...c,
          key: c.name + '-key',
          category: c.categoryIds.map((id) => ({ id })),
        })),
      );
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    calls.push({ action, body, url });
    if (state.fail === action) return send({}, 403);
    if (action === 'collectionCategories:create') {
      const created = { id: String(state.categories.length + 1), ...body };
      state.categories.push(created);
      return send(created);
    }
    if (action === 'collectionCategories:update') {
      const cat = state.categories.find((c) => c.id === url.searchParams.get('filterByTk'));
      cat.name = body.name;
      return send([cat]);
    }
    if (action === 'collections:update') {
      const names = url.searchParams.getAll('filterByTk[]');
      for (const item of state.collections)
        if (names.includes(item.name) && !state.ignore) item.categoryIds = body.category.map(String);
      return send([]);
    }
    return send({}, 400);
  });
  await new Promise((done) => service.listen(0, '127.0.0.1', done));
  t.after(() => service.close());
  const run = async (...args) => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['dist/cli.js', ...args, '--env', 'lab', '--json'],
        {
          env: { ...process.env, ORCHISKY_HOME: dir, ORCHISKY_TOKEN_LAB: 'local-fixture' },
          windowsHide: true,
        },
      );
      const r = JSON.parse(stdout);
      return r.result || r;
    } catch (e) {
      throw new Error(JSON.parse(e.stderr).error);
    }
  };
  await run(
    'env',
    'add',
    '--url',
    'http://127.0.0.1:' + service.address().port,
    '--mode',
    'sandbox',
    '--prefix',
    't_',
  );
  const change = (...args) => run('collection', 'categorize', '--file', file, ...args);
  const restore = (b, ...args) => run('collection', 'restore-categories', '--backup', b, ...args);
  return { calls, state, change, restore, run, write };
}

test('完整命令只发送分类 ID 和目标表名，恢复旧名称和多分类，保留新增空组', async (t) => {
  const { calls, state, change, restore } = await scenario(t);
  const before = await change('--dry-run');
  assert.equal(calls.length, 0);
  const result = await change('--expect', before.before);
  assert.equal(result.status, 'verified');
  assert.deepEqual(state.collections[0].categoryIds, ['2', '3']);
  assert.deepEqual(state.collections[1].categoryIds, ['1']);
  assert.equal(state.categories[0].name, '第一组');
  assert.equal((await change('--dry-run')).status, 'unchanged');
  assert.equal(calls.length, 3);
  const assigned = calls[1];
  assert.equal(assigned.action, 'collections:update');
  assert.deepEqual(assigned.url.searchParams.getAll('filterByTk[]'), ['t_a']);
  assert.deepEqual(assigned.url.searchParams.getAll('whitelist[]'), ['category']);
  assert.deepEqual(assigned.body, { category: [2, 3] });
  const undo = await restore(result.backup, '--dry-run');
  await restore(result.backup, '--expect', undo.before);
  assert.deepEqual(state.collections, stage().collections);
  assert.equal(state.categories[0].name, '旧组');
  assert.equal(state.categories.length, 3);
  await assert.rejects(restore(result.backup, '--dry-run'), /已变动/);
});

test('指纹绑定目标清单及现场分类，旧预览、改文件和只读环境均不写入', async (t) => {
  const { change, state, calls, write, run } = await scenario(t);
  const { before } = await change('--dry-run');
  write({ groups: [{ name: '旁组', collections: ['t_b'] }] });
  await assert.rejects(change('--expect', before), /重新预览/);
  write(plan);
  state.collections[0].categoryIds = ['1'];
  await assert.rejects(change('--expect', before), /重新预览/);
  await run('env', 'update', '--mode', 'readonly');
  const read = await change('--dry-run');
  await assert.rejects(change('--expect', read.before), /只读/);
  assert.equal(calls.length, 0);
});

test('分类写入异常或回读不一致即停止，重新预览不重建已添加的分组', async (t) => {
  const { change, state, calls } = await scenario(t);
  state.fail = 'collections:update';
  const p = await change('--dry-run');
  await assert.rejects(change('--expect', p.before), /403.*操作记录/);
  assert.equal(calls.length, 2);
  state.fail = undefined;
  state.ignore = true;
  const v = await change('--dry-run');
  await assert.rejects(change('--expect', v.before), /回读与预期不符/);
  assert.equal(state.categories[0].name, '旧组');
  state.ignore = false;
  const again = await change('--dry-run');
  assert.equal((await change('--expect', again.before)).status, 'verified');
  assert.equal(calls.filter((c) => c.action === 'collectionCategories:create').length, 1);
});
