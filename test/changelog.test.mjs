import test from 'node:test';
import assert from 'node:assert/strict';
import { blank } from '../dist/factory.js';
import { parse } from '../dist/args.js';
import { revision, uid, walk, kids } from '../dist/tree.js';
import { Draft } from '../dist/edit.js';
import { recordChange, pageLog, withoutLogText } from '../dist/pages/changelog.js';
import { run } from '../dist/operations.js';
import { model } from './fixtures.mjs';

function server(page) {
  return {
    target: { url: 'http://127.0.0.1', prefix: 't_ai_test_', root: '101', alias: 'test' },
    collection: async () => structuredClone(model),
    plugins: async () => ['high-performance-table', 'block-table', 'action-import-pro', 'action-export-pro'],
    route: async () => ({ ...page.route, id: 102, parentId: 101 }),
    schema: async () => structuredClone(page.schema),
    request: async (key) => {
      assert.equal(key, 'uiSchemas:list');
      return [];
    },
  };
}

test('隐藏日志与页面修改一起预览、复用、移至行尾和恢复，保留普通 Markdown', async () => {
  const page = blank('sample-page', '列表');
  const first = new Draft(page.schema);
  recordChange(first, 'page create');
  const { block, row, grid } = pageLog(first.root);
  assert.deepEqual(block['x-block-linkage-rules'], [
    { actions: [{ operator: 'hidden' }], condition: { $and: [] }, conditionType: 'advanced' },
  ]);
  assert.equal(block['x-component'], 'Markdown.Void');
  assert.match(block['x-component-props'].content, /^- 日期：\d{4}-\d{2}-\d{2}\s+Codex修改：创建页面$/);
  const other = structuredClone(row);
  walk(other).forEach((n, i) => (n['x-uid'] = 'manual' + i));
  const manual = walk(other).at(-1);
  manual['x-component-props'].content = '原有业务说明';
  first.insert(grid, 'notes', other);
  const edit = new Draft(first.root);
  recordChange(edit, 'filter add', '按名称筛选');
  const log = pageLog(edit.root);
  assert.equal(uid(log.block), uid(block));
  assert.equal(kids(log.grid).at(-1), log.row);
  assert.equal(log.block['x-component-props'].content.split('\n').length, 2);
  assert.match(log.block['x-component-props'].content, /按名称筛选$/);
  assert.equal(
    walk(edit.root).find((n) => uid(n) === uid(manual))['x-component-props'].content,
    '原有业务说明',
  );
  assert.deepEqual(
    edit.changes.map((c) => c.kind),
    ['patch', 'move'],
  );
  const original = new Draft(edit.root);
  for (const op of edit.undo) original.replay(op);
  assert.equal(revision(original.root), revision(first.root));
  assert.throws(() => recordChange(edit, 'block add', '{{ token }}'), /纯文本/);
  assert.throws(() => recordChange(edit, 'block add', '一行\n多行'), /纯文本/);
  assert.throws(() => recordChange(edit, 'block add', '长'.repeat(101)), /纯文本/);
});

test('优先复用人工预留的隐藏模板，保留自定义属性，普通可见模板不接管', () => {
  const d = new Draft(blank('sample-page', '列表').schema);
  recordChange(d, 'page create');
  const { block } = pageLog(d.root);
  block['x-uid'] = 'custom';
  block['x-component-props'] = { content: '日期：codex修改：', custom: true };
  const visible = new Draft(d.root);
  delete pageLog(visible.root).block['x-block-linkage-rules'];
  assert.equal(pageLog(visible.root), undefined);
  recordChange(d, 'block add');
  assert.equal(uid(pageLog(d.root).block), 'custom');
  assert.equal(block['x-component-props'].custom, true);
  assert.match(block['x-component-props'].content, /Codex修改：添加区块$/);
  assert.equal(block['x-component-props'].content.split('\n').length, 1);
  const after = withoutLogText(d.root);
  recordChange(d, 'filter add');
  assert.equal(withoutLogText(d.root), after);
  assert.equal(walk(d.root).filter((n) => n['x-component'] === 'Markdown.Void').length, 1);
});

test('已有空页签用 page fill，不重建路由，不覆盖已有区块，仅在真实改动时追加说明', async () => {
  const page = blank('sample-page', '列表');
  const api = server(page);
  const { cmd, o } = parse([
    'page',
    'fill',
    '--page',
    uid(page.schema),
    '--env',
    'test',
    '--file',
    'examples/page.json',
    '--note',
    '补充物料列表',
    '--dry-run',
  ]);
  const pre = await run(api, cmd, o);
  assert.equal(pre.reversible, true);
  assert.equal(pre.changes.length, 2);
  assert.equal(pre.changes[1].key, 'codex_log');
  assert.equal(pageLog(page.schema), undefined);
  const d = new Draft(page.schema);
  recordChange(d, 'page create');
  page.schema = d.root;
  const follow = await run(api, cmd, o);
  assert.deepEqual(
    follow.changes.map((c) => c.kind),
    ['insert', 'patch'],
  );
  assert.equal(follow.changes[0].before, uid(pageLog(page.schema).row));
  const filled = await run(api, cmd, { ...o, tab: uid(kids(page.schema)[0]) });
  assert.equal(filled.after, follow.after);
  const { grid } = pageLog(page.schema);
  d.insert(grid, 'manual', { 'x-uid': 'manual', 'x-component': 'Grid.Row', type: 'void' });
  await assert.rejects(run(api, cmd, o), /目标页签非空/);
  await assert.rejects(run({ ...api, target: { ...api.target, prefix: 'unrelated_' } }, cmd, o), /prefix/);
  const check = await run(api, 'page verify', { page: o.page });
  assert.equal(check.valid, false);
  assert.equal(check.changeLog.last, false);
  assert.throws(() => parse(['page', 'inspect', '--page', o.page, '--note', '备注']), /参数/);
});

test('重跑创建命令保留历史说明，忽略说明差异但拒绝覆盖手工配置', async () => {
  const page = blank('sample-page', '列表');
  const api = server(page);
  api.routes = async (q) =>
    q.id ? [{ id: 101, type: 'group' }] : [{ ...page.route, id: 102, parentId: 101 }];
  const opts = { parent: '101', title: '列表', key: 'sample-page', 'dry-run': 'true' };
  assert.equal((await run(api, 'page create', opts)).status, 'unchanged');
  const d = new Draft(page.schema);
  recordChange(d, 'page create', '原始说明');
  page.schema = d.root;
  const result = await run(api, 'page create', { ...opts, note: '另一份说明' });
  assert.equal(result.status, 'unchanged');
  assert.equal(result.before, revision(page.schema));
  assert.equal(result.after, result.before);
  page.schema.title = '人工修改';
  await assert.rejects(run(api, 'page create', opts), /已有页面配置不同/);
});
