import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from '../dist/args.js';
import { explainLayout } from '../dist/pages/explain.js';
import { blank } from '../dist/factory.js';
import { Draft } from '../dist/edit.js';
import { pageLog, recordChange } from '../dist/pages/changelog.js';
import { run } from '../dist/operations.js';

let counter = 0;
const node = (type, props = {}, ...children) => ({
  'x-uid': 'test' + ++counter,
  'x-component': type,
  ...props,
  properties: Object.fromEntries(children.map((child) => [child['x-uid'], child])),
});
const field = (name, props = {}) =>
  node('CollectionField', { 'x-collection-field': 'cards.' + name, ...props });

test('识别固定表格的合并单元格、字段范围和联动引用，不把子表字段归给主表', () => {
  const other = node('AssociationField.SubTableV2', {}, field('nested'));
  const table = node(
    'table',
    {},
    node('thead', {}, node('tr', {}, node('th', { 'x-component-props': { colSpan: 2 } }))),
    node(
      'tbody',
      {},
      node(
        'tr',
        {},
        node('th', { 'x-component-props': { rowSpan: 2 } }),
        node('td', {}, field('qty', { 'x-component-props': { min: 0, max: 50 } }), other),
      ),
      node('tr', {}, node('td', {}, field('qty2'))),
    ),
    node(
      'tfoot',
      {},
      node(
        'tr',
        {},
        node('td', {}, field('total', { 'x-reactions': { dependencies: ['qty2'], run: 'neverExecuted()' } })),
      ),
    ),
  );
  const card = node(
    'CardItem',
    { 'x-decorator': 'FormBlockProvider', 'x-decorator-props': { collection: 'cards', action: 'get' } },
    table,
  );
  const out = explainLayout(node('Tabs.TabPane', { title: '编辑清单' }, card));
  assert.equal(out.layoutTables.length, 1);
  const detail = out.layoutTables[0];
  assert.equal(detail.mode, 'edit');
  assert.deepEqual(detail.tabs, ['编辑清单']);
  assert.equal(detail.rowCount, 2);
  assert.equal(detail.collection, 'cards');
  assert.deepEqual(detail.fields, [
    { row: 1, binding: 'cards.qty', min: 0, max: 50 },
    { row: 2, binding: 'cards.qty2' },
  ]);
  assert.deepEqual(detail.footer, [{ binding: 'cards.total', references: ['cards.qty2'] }]);
  assert.deepEqual(
    detail.spans.map((x) => [x.rowSpan, x.colSpan]),
    [
      [1, 2],
      [2, 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(out), /neverExecuted/);
  assert.equal(explainLayout(table).layoutTables.length, 0);
});

test('只在显式查询时返回标准说明，隐藏普通 Markdown 和敏感说明', async () => {
  const page = blank('test-card', '清单');
  const draft = new Draft(page.schema);
  recordChange(draft, 'page fill', '新增核对表');
  const log = pageLog(draft.root);
  log.block['x-component-props'].content +=
    '\n普通说明\n- 日期：2026-01-01 Codex修改：token=private\n- 日期：2026-01-02 Codex修改：{{someCode}}';
  const api = {
    target: { url: 'http://localhost' },
    route: async () => page.route,
    schema: async () => draft.root,
  };
  const args = ['page', 'inspect', '--page', page.route.schemaUid];
  const before = await run(api, 'page inspect', parse(args).o);
  assert.equal(before.changeNotes, undefined);
  const result = await run(api, 'page inspect', parse([...args, '--explain']).o);
  assert.deepEqual(result.layoutTables, []);
  assert.deepEqual(
    result.changeNotes.map((x) => x.note),
    ['新增核对表', '（说明已隐藏）', '（说明已隐藏）'],
  );
  assert.doesNotMatch(JSON.stringify(result), /普通说明|private|someCode/);
  assert.throws(() => parse(['page', 'verify', '--page', page.route.schemaUid, '--explain']));
});
