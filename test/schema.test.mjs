import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse, isWrite } from '../dist/args.js';
import { readJson, configOf } from '../dist/config.js';
import { fieldInput, resolveFields, sameField } from '../dist/schema.js';
import { lookupIds, collectionDefinition } from '../dist/catalog.js';
import { metadata } from '../dist/create.js';

const parent = readJson('examples/schema/order.json');
const child = readJson('examples/schema/order-line.json');
const reverse = readJson('examples/schema/order-items.json');
const target = configOf({ env: 'a', url: 'http://127.0.0.1', mode: 'sandbox', prefix: 't_ai_test_' });
const column = (model, name) => model.fields.find((f) => f.name === name);
const clone = (model, name) => structuredClone(column(model, name));
test('新表 JSON 快照与同表历史记录只能用已声明的字段', async () => {
  const data = {
    name: 'snapshot',
    type: 'json',
    interface: 'json',
    uiSchema: { title: '快照', type: 'object', 'x-component': 'Input.JSON' },
  };
  fieldInput(data, true);
  assert.throws(() => fieldInput(data), /新表/);
  assert.throws(() => fieldInput({ ...data, type: 'string' }, true), /标准 JSON/);
  const previous = {
    ...clone(child, 'assocOrder'),
    name: 'previous',
    foreignKey: 'previousId',
    target: parent.name,
  };
  const input = { fields: [clone(parent, 'id'), clone(parent, 'code'), previous] };
  const api = fake();
  api.request = () => assert.fail('同表不请求未创建的表');
  assert.equal(await resolveFields(api, parent.name, input, true, null), input);
  previous.uiSchema['x-component-props'].fieldNames.label = 'missing';
  await assert.rejects(resolveFields(api, parent.name, input, true, null), /显示字段/);
});
test('新表多对多检查前缀、主键、独立中间表和重放', async () => {
  const f = {
    name: 'links',
    type: 'belongsToMany',
    interface: 'm2m',
    target: child.name,
    foreignKey: 'parentId',
    otherKey: 'childId',
    sourceKey: 'id',
    targetKey: 'id',
    through: parent.name + '_links',
    constraints: false,
    uiSchema: {
      title: '适用明细',
      type: 'array',
      'x-component': 'AssociationField',
      'x-component-props': { multiple: true, fieldNames: { label: 'title', value: 'id' } },
    },
  };
  fieldInput(f, true);
  assert.throws(() => fieldInput({ ...f, otherKey: 'parentId' }, true), /不同外键/);
  assert.throws(() => fieldInput(f), /新表/);
  const api = fake();
  const input = { fields: [f] };
  const resolve = (fields, current = null) => resolveFields(api, parent.name, { fields }, true, current);
  assert.deepEqual(await resolve([f]), input);
  await assert.rejects(resolve([f, f]), /共用/);
  await assert.rejects(resolve([{ ...f, target: 'users' }]), /prefix/);
  await assert.rejects(resolve([{ ...f, through: 't_ai_test_other_links' }]), /中间表/);
  api.request = async () => [api.m, { name: f.through }];
  await assert.rejects(resolve([f]), /已被占用/);
  assert.deepEqual(await resolve([f], input), input);
});
function fake() {
  const m = structuredClone(child);
  column(m, 'assocOrder').key = 'child';
  return { target, request: async () => [m], plugins: async () => ['field-sequence', 'file-manager'], m };
}
test('字段详情只选择表结构，查询映射只能精确匹配，保留歧义', async () => {
  assert.equal(parse('collection inspect --name demo --definition'.split(' ')).o.definition, 'true');
  assert.equal(isWrite('collection lookup'), false);
  const def = collectionDefinition({ ...parent, dbOptions: { connection: 'x' } });
  assert.ok(!Object.hasOwn(def, 'dbOptions'));
  assert.deepEqual(column(def, 'code').patterns, column(parent, 'code').patterns);
  const api = {
    target,
    collection: async () => child,
    request: async (p, params, body) => {
      assert.equal(body, undefined);
      assert.equal(p, child.name + ':list');
      assert.deepEqual(params.fields, ['id', 'title']);
      assert.deepEqual(params.filter.title.$in, ['B', 'A', 'C']);
      return [
        { title: 'A', id: 5 },
        { title: 'B', id: 2 },
        { title: 'B', id: 4 },
      ];
    },
  };
  const opts = { name: child.name, field: 'title', values: 'B,A,C' };
  assert.deepEqual((await lookupIds(api, opts)).rows, [
    { value: 'B', status: 'ambiguous', id: undefined },
    { value: 'A', status: 'matched', id: 5 },
    { value: 'C', status: 'notFound', id: undefined },
  ]);
  await assert.rejects(lookupIds(api, { ...opts, name: 'users' }), /prefix/);
  await assert.rejects(lookupIds(api, { ...opts, field: 'assocOrder' }), /单行文本/);
  await assert.rejects(lookupIds(api, { ...opts, values: 'a,a' }), /精确值/);
});
test('日期、日期时间、编号、附件与审计字段按 1.7 接口校验', () => {
  for (const f of [...parent.fields, ...child.fields]) fieldInput(f, true);
  fieldInput(reverse);
  assert.throws(() => fieldInput({ ...clone(parent, 'occurredAt'), interface: 'date' }, true), /不支持/);
  assert.throws(() => fieldInput({ ...clone(parent, 'createdBy'), target: 'accounts' }, true), /审计用户/);
  assert.throws(() => fieldInput({ ...clone(parent, 'files'), target: 'users' }, true), /标准附件/);
  assert.throws(() => fieldInput({ ...reverse, reverseKey: 'untrusted' }), /配置键/);
  assert.throws(() => fieldInput(reverse, true), /先创建/);
  assert.throws(() => fieldInput(clone(child, 'assocOrder')), /仅新表/);
  const code = clone(parent, 'code');
  code.patterns.at(-1).options.key = 5;
  assert.throws(() => fieldInput(code, true), /配置键/);
  const other = clone(parent, 'code');
  assert.ok(sameField(code, other, (a, b) => a.type === b.type));
  assert.throws(
    () =>
      fieldInput(
        {
          name: 'opt',
          type: 'string',
          interface: 'select',
          defaultValue: 'Z',
          uiSchema: { title: '选项', enum: [{ value: 'A', label: 'A' }] },
        },
        true,
      ),
    /默认值/,
  );
});
test('反向字段按目标表和外键解析，只连接未占用的已有关系', async () => {
  const api = fake();
  const check = (v = reverse) => resolveFields(api, parent.name, v, false, parent);
  const r = await check();
  assert.equal(r.reverseKey, 'child');
  assert.equal(r.reverseOf, undefined);
  await assert.rejects(check({ ...reverse, target: 'users' }), /prefix/);
  await assert.rejects(check({ ...reverse, foreignKey: 'differentId' }), /不匹配/);
  const incorrect = structuredClone(reverse);
  incorrect.uiSchema['x-component-props'].fieldNames.label = 'absent';
  await assert.rejects(check(incorrect), /显示字段/);
  column(api.m, 'assocOrder').reverseKey = 'inUse';
  await assert.rejects(check(), /已配对/);
  const existing = { ...parent, fields: [...parent.fields, { ...r, key: 'inUse' }] };
  assert.equal((await resolveFields(api, parent.name, reverse, false, existing)).reverseKey, 'child');
});
test('拒绝超出范围的关联、共用的附件中间表及缺插件的环境', async () => {
  const api = fake();
  const resolve = (...fields) => resolveFields(api, parent.name, { fields }, true, null);
  const a = clone(child, 'assocOrder');
  a.target = 'out_of_scope';
  await assert.rejects(resolve(a), /prefix/);
  const file = clone(parent, 'files');
  await assert.rejects(resolve(file, file), /共用/);
  await assert.rejects(resolve({ ...file, through: 't_ai_test_unrelated' }), /中间表/);
  const emp = clone(child, 'assocOrder');
  emp.target = child.name;
  await assert.rejects(resolve(emp, emp), /外键重复/);
  api.plugins = async () => [];
  await assert.rejects(resolve(file), /文件管理/);
  await assert.rejects(resolve(clone(parent, 'code')), /编号插件/);
});
test('建表指纹绑定待建定义，预览后更改文件不能提交', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'schema-check-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'table.json');
  const data = readJson('examples/material.json');
  const api = {
    target,
    request: async (path, _, body) => {
      assert.equal(body, undefined);
      assert.equal(path, 'collections:list');
      return [];
    },
  };
  writeFileSync(file, JSON.stringify(data));
  const pre = await metadata(api, 'collection create', { file, 'dry-run': 'true' });
  data.title += '-修订';
  writeFileSync(file, JSON.stringify(data));
  await assert.rejects(
    metadata(api, 'collection create', { file, 'confirm-schema': data.name, expect: pre.before }),
    /指纹/,
  );
});
