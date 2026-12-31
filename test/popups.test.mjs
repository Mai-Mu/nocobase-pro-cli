import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parse } from '../dist/args.js';
import { readJson } from '../dist/config.js';
import { Draft } from '../dist/edit.js';
import { run } from '../dist/operations.js';
import { revision, uid, tables, walk, verify, child, kids } from '../dist/tree.js';
import { workspacePage } from '../dist/pages/workspace.js';
import { appendPopups } from '../dist/pages/popups.js';
import { models } from './workspace-fixture.mjs';

const file = fileURLToPath(new URL('../examples/popups.json', import.meta.url));
async function sample() {
  const { api, w, order, line } = models();
  const { plan } = await workspacePage(api, w);
  const [b] = tables(plan.schema);
  const row = child(b, 'HighPerformanceTable').properties.rowActions;
  const input = readJson(file);
  input.actionColumn = uid(row);
  input.tables.history.dataScope = [{ path: 'review', eq: 'approved' }];
  return { api, w, plan, input, options: { block: uid(b) }, order, line };
}

test('弹窗只向原操作列追加，限制当前单和固定范围，可重放和精确撤销', async () => {
  const { api, plan, input, options, order, line } = await sample();
  const d = new Draft(plan.schema);
  const before = revision(d.root);
  await appendPopups(api, d, options, input);
  assert.deepEqual(d.missing, []);
  assert.deepEqual([...d.models], [order.name, line.name]);
  assert.deepEqual(
    d.changes.map((c) => c.kind),
    ['insert', 'patch'],
  );
  assert.equal(tables(d.root).length, 4);
  const popup = walk(d.root).find((n) => n.title === '明细履历' && n['x-action']);
  assert.equal(popup['x-action-context'].collection, order.name);
  assert.equal(popup['x-acl-action'], line.name + ':list');
  assert.ok(!walk(popup).some((n) => ['create', 'update', 'destroy', 'submit'].includes(n['x-action'])));
  assert.deepEqual(tables(popup)[0]['x-decorator-props'].params.filter, {
    $and: [{ assocOrder: { id: { $eq: '{{$nPopupRecord.id}}' } } }, { review: { $eq: 'approved' } }],
  });
  assert.equal(walk(d.root).length, new Set(walk(d.root).map(uid)).size);
  assert.deepEqual((await verify(api, d.root)).errors, []);
  const replay = new Draft(d.root);
  await appendPopups(api, replay, options, input);
  assert.deepEqual(replay.changes, []);
  const original = new Draft(d.root);
  for (const step of d.undo) original.replay(step);
  assert.equal(revision(original.root), before);
  popup.title = '人工修改';
  await assert.rejects(appendPopups(api, new Draft(d.root), options, input), /已变化/);
});

test('拒绝跨作用域、重名、无来源、写入按钮及模糊操作列', async () => {
  const { api, plan, input, options } = await sample();
  const rejects = async (patch, reason) => {
    const next = structuredClone(input);
    patch(next);
    await assert.rejects(appendPopups(api, new Draft(plan.schema), options, next), reason);
  };
  await rejects((x) => (x.rowActions[0].title = '本单明细'), /同名行按钮/);
  await rejects((x) => (x.tables.history.edit = true), /只读/);
  await rejects((x) => (x.tables.history.collection = 'external'), /prefix/);
  await rejects((x) => (x.tables.history.dataScope[0].eq = 'unknown'), /选项/);
  await rejects((x) => (x.actionColumn = 'wrong'), /操作列/);
  await rejects((x) => delete x.rowActions[0].via, /反向关联/);
  await rejects((x) => (x.rowActions[0].via = 'assocMaterial'), /当前来源表/);
  await rejects((x) => (x.tables.history.toolbar = []), /未知配置/);
  const table = child(tables(plan.schema)[0], 'HighPerformanceTable');
  table.properties.extra = structuredClone(table.properties.rowActions);
  for (const n of walk(table.properties.extra)) n['x-uid'] = 'extra_' + uid(n);
  child(table.properties.extra, 'Space').properties = {};
  await rejects((x) => delete x.actionColumn, /匹配多个/);
  const d = new Draft(plan.schema);
  await appendPopups(api, d, options, input);
  assert.equal(
    kids(child(child(tables(d.root)[0], 'HighPerformanceTable').properties.extra, 'Space')).length,
    0,
  );
});

test('命令要求页级指纹，预览只读并展示预计变更和原页恢复范围', async () => {
  const { api, plan, options } = await sample();
  const params = [
    'table',
    'popups',
    '--page',
    uid(plan.schema),
    '--root',
    '17',
    '--env',
    'demo',
    '--block',
    options.block,
    '--file',
    file,
    '--note',
    '追加只读履历',
  ];
  assert.throws(() => parse(params), /expect/);
  const { cmd, o } = parse([...params, '--dry-run']);
  api.route = async () => ({ ...plan.route, parentId: 17 });
  api.schema = async () => plan.schema;
  api.request = async (action, _params, body) => {
    assert.equal(action, 'uiSchemas:list');
    assert.equal(body, undefined);
    return [];
  };
  const result = await run(api, cmd, o);
  assert.equal(result.status, 'preview');
  assert.equal(result.reversible, true);
  assert.equal(result.structure.tables.length, 4);
  assert.equal(result.before, revision(plan.schema));
  assert.equal(result.changes.filter((c) => c.kind === 'insert').length, 2);
  await assert.rejects(run(api, cmd, { ...o, expect: 'outdated' }), /指纹/);
});

test('工作区固定范围不能开放编辑或覆盖所属行', async () => {
  const { w, api } = await sample();
  const details = w.tables.lines;
  details.dataScope = [{ path: 'review', eq: 'approved' }];
  await assert.rejects(workspacePage(api, w), /固定范围/);
  Object.assign(details, { create: false, edit: false });
  const { plan } = await workspacePage(api, w);
  const [globalList, scopedList] = tables(plan.schema).slice(1);
  assert.equal(globalList['x-decorator-props'].params.filter.$and.length, 1);
  assert.equal(scopedList['x-decorator-props'].params.filter.$and.length, 2);
});
