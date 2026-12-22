import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../dist/http.js';
import { parse } from '../dist/args.js';
import { configOf } from '../dist/config.js';
import { blank } from '../dist/factory.js';
import { metadata } from '../dist/create.js';
import { changeMenu } from '../dist/pages/menu.js';
import { model } from './fixtures.mjs';

const target = configOf({
  env: 'lab',
  url: 'http://127.0.0.1',
  mode: 'sandbox',
  prefix: 't_ai_test_',
  root: '101',
});

test('表结构提交必须单独指定准确的目标，不能从页面命令继承', async () => {
  const name = model.name;
  const api = new Api(target);
  for (const [cmd, args, key] of [
    ['collection create', '--file examples/material.json', name],
    ['field add', '--collection ' + name + ' --file examples/field.json', name + '.purchaseDays'],
    ['field update', '--collection ' + name + ' --field name --title 物料名称', name + '.name'],
  ]) {
    const argv = (cmd + ' --env lab ' + args).split(' ');
    assert.throws(() => parse(argv), /confirm-schema/);
    assert.throws(() => parse([...argv, '--expect', 'abc']), /confirm-schema/);
    const { o } = parse([...argv, '--confirm-schema', key]);
    await assert.rejects(metadata({ target }, cmd, { ...o, 'confirm-schema': undefined }), /confirm-schema/);
    await assert.rejects(metadata({ target }, cmd, { ...o, 'confirm-schema': key + '2' }), /confirm-schema/);
    assert.equal(parse([...argv, '--dry-run']).o['dry-run'], 'true');
  }
  assert.throws(
    () =>
      parse(['page', 'build', '--env', 'lab', '--parent', '101', '--file', 'a', '--confirm-schema', name]),
    /不支持/,
  );
  await assert.rejects(api.request('collections:create', {}, model), /confirm-schema/);
  await assert.rejects(
    api.request('collections/' + name + '/fields:create', {}, { name: 'abc' }, name + '.def'),
    /confirm-schema/,
  );
  await assert.rejects(
    api.request('collections/' + name + '/fields:update', { filterByTk: 'abc' }, {}, name),
    /confirm-schema/,
  );
  await assert.rejects(api.request('fields:create', {}, { name: 'abc' }), /不支持/);
});

test('明确授权的表结构命令使用模拟接口校验预览与目标，不连接数据库', async () => {
  let data = null;
  const calls = [];
  const api = {
    target,
    collection: async () => structuredClone(data),
    request: async (path, params, body, key) => {
      if (path === 'collections:list') return data ? [{ name: data.name }] : [];
      calls.push([path, key]);
      if (path === 'collections:create') data = structuredClone(body);
      else if (path.endsWith('fields:create')) data.fields.push(body);
      else assert.fail('不支持的请求');
    },
  };
  for (const [cmd, o, name] of [
    ['collection create', { file: 'examples/material.json' }, model.name],
    ['field add', { file: 'examples/field.json', collection: model.name }, model.name + '.purchaseDays'],
  ]) {
    const n = calls.length;
    const pre = await metadata(api, cmd, { ...o, 'dry-run': 'true' });
    assert.equal(pre.status, 'preview');
    assert.equal(calls.length, n);
    const out = await metadata(api, cmd, { ...o, expect: pre.before, 'confirm-schema': name });
    assert.equal(out.status, 'verified');
    assert.equal(calls.length, n + 1);
    assert.equal(calls[n][1], name);
  }
});

test('菜单预览限制分组和页面范围，检查同名、页面内容与指纹', async () => {
  const { route, schema } = blank('example-abc', '原页面');
  const rows = [
    { id: 101, type: 'group' },
    { id: 102, type: 'group', parentId: 101 },
    { id: 103, type: 'group', parentId: 101 },
    { id: 104, type: 'group', parentId: 12 },
  ];
  const page = { ...route, parentId: 102, id: 300 };
  const api = {
    target,
    route: async () => page,
    schema: async () => schema,
    request: async (path) => {
      assert.equal(path, 'uiSchemas:list');
      return [];
    },
    routes: async (query) => rows.filter((row) => Object.entries(query).every(([k, v]) => row[k] === v)),
  };
  const move = { from: '102', parent: '103', page: route.schemaUid, title: '新页面', 'dry-run': 'true' };
  const pre = await changeMenu(api, 'page move', move);
  assert.equal(pre.status, 'preview');
  assert.equal(pre.from.schemaUid, route.schemaUid);
  assert.equal(pre.to.title, '新页面');
  await assert.rejects(changeMenu(api, 'page move', { ...move, parent: '104' }), /root/);
  await assert.rejects(changeMenu(api, 'page move', { ...move, 'dry-run': undefined }), /expect/);
  const group = { parent: '101', key: 'test-new', title: '新分组', before: '102', 'dry-run': 'true' };
  assert.equal((await changeMenu(api, 'group create', group)).status, 'preview');
  await assert.rejects(changeMenu(api, 'group create', { ...group, before: '104' }), /参照菜单/);
  schema.title = '有人改了原页面';
  await assert.rejects(changeMenu(api, 'page move', { ...move, expect: pre.before }), /指纹/);
  rows.push({ parentId: 103, id: 302, title: '新页面' });
  await assert.rejects(changeMenu(api, 'page move', move), /同名/);
});
