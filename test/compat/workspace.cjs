const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
module.exports = async ({ cli, cliRoot, parentId, work, agent, app }) => {
  // 使用适配套件刚生成的 SQLite 采购单与明细。既验证列表字段投影，也验证变量嵌套弹窗和 V2 明细。
  const response = await agent.resource('t_ai_test_order_line').list({
    fields: ['id', 'title', 'assocOrder.id', 'assocOrder.code', 'assocOrder.date'],
    appends: [],
    pageSize: 5001,
    sort: ['-id'],
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].assocOrder.date, '2026-01-02');
  assert.ok(response.body.data[0].assocOrder.id);
  assert.ok(response.body.data[0].assocOrder.code);
  // 详情汇总从父单据取关联数组和每行的单值对象。只使用列表投影，且条件限定在当前单据。
  const parent = response.body.data[0].assocOrder.id;
  const detail = await agent.resource('t_ai_test_order').list({
    fields: ['id', 'assocItems.id', 'assocItems.title', 'assocItems.assocOrder.id'],
    filter: { $and: [{ id: { $eq: parent } }] },
    appends: [],
    pageSize: 2,
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.length, 1);
  const items = detail.body.data[0].assocItems;
  assert.equal(items.length, 1);
  assert.equal(items[0].id, response.body.data[0].id);
  assert.equal(items[0].assocOrder.id, parent);
  assert.equal(items[0].title, response.body.data[0].title);
  const scoped = await agent.resource('t_ai_test_order_line').list({
    fields: ['id'],
    filter: { $and: [{ assocOrder: { id: { $eq: parent } } }] },
    pageSize: 10,
  });
  assert.equal(scoped.status, 200);
  assert.equal(scoped.body.data.length, 1);
  assert.equal(scoped.body.data[0].id, items[0].id);
  const empty = await agent.resource('t_ai_test_order_line').list({
    fields: ['id'],
    filter: { $and: [{ assocOrder: { id: { $eq: -1 } } }] },
    pageSize: 10,
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data, []);
  const page = (await cli('page create --parent ' + parentId + ' --title 采购登记 --key workspace-example'))
    .page;
  const root = ' --root ' + parentId + ' --page ' + page;
  const base = 'page fill' + root + ' --file examples/workspace.json';
  const dry = await cli(base + ' --dry-run');
  assert.equal(dry.status, 'preview');
  assert.deepEqual(dry.missing, []);
  assert.equal(dry.structure.tables.length, 3);
  const first = await cli(base + ' --expect ' + dry.before);
  assert.equal(first.status, 'verified');
  assert.equal(first.after, dry.after);
  assert.equal((await cli(base + ' --dry-run')).status, 'unchanged');
  const check = await cli('page verify' + root + ' --file examples/workspace.json');
  assert.ok(check.valid && check.changeLog.hidden && check.changeLog.last);
  assert.equal(check.tables.length, 3);
  assert.ok(check.tables.every((t) => !t.missingDefaults.length && t.filters.length === 0));
  const samples = await cli('sample inspect' + root);
  assert.equal(samples.queries, 2);
  assert.deepEqual(
    samples.blocks.map((b) => b.status),
    ['unchanged', 'unchanged', 'skipped'],
  );
  assert.ok((await cli('page verify' + root + ' --backup ' + first.backup)).valid);
  const inspected = await cli('page inspect --structure --page ' + page);
  assert.ok(inspected.structure.some((n) => n['x-component'] === 'AssociationField.SubTableV2'));
  assert.ok(
    inspected.structure.some(
      (n) =>
        n['x-decorator-props']?.params?.filter?.$and?.[0]?.assocOrder?.id?.$eq === '{{$nPopupRecord.id}}',
    ),
  );
  const next = JSON.parse(fs.readFileSync(path.join(cliRoot, 'examples/workspace.json'), 'utf8'));
  next.key += '-revised';
  next.tables.orders.columns[1].width += 20;
  const file = path.join(work, 'revised-workspace.json');
  fs.writeFileSync(file, JSON.stringify(next));
  const upgrade = 'page fill' + root + ' --upgrade ' + first.backup;
  const preview = await cli(upgrade + ' --dry-run', '--file', file);
  assert.equal(preview.before, first.after);
  assert.deepEqual(
    preview.changes.map((c) => c.kind),
    ['insert', 'remove', 'patch'],
  );
  const result = await cli(upgrade + ' --expect ' + preview.before, '--file', file);
  assert.equal(result.status, 'verified');
  assert.ok((await cli('page verify' + root, '--file', file)).valid);
  const stale = await cli('page verify' + root + ' --backup ' + first.backup);
  assert.equal(stale.valid, false);
  assert.ok(stale.differences[0].total > 0);
  await assert.rejects(
    cli('page restore' + root + ' --backup ' + first.backup + ' --dry-run'),
    /备份后页面已变化/,
  );
  for (const change of [result, first]) {
    const restore = 'page restore' + root + ' --backup ' + change.backup;
    const before = await cli(restore + ' --dry-run');
    assert.equal(before.before, change.after);
    assert.equal(before.after, change.before);
    assert.equal((await cli(restore + ' --expect ' + before.before)).status, 'verified');
  }
  assert.equal((await cli('page verify --page ' + page)).fingerprint, dry.before);
  assert.equal(await app.db.getRepository('t_ai_test_order_line').count(), 1);
  console.log('已核对主从表、分页投影、蓝图、升级、冲突保护与两级回退');
};
