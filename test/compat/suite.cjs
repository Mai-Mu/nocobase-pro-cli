const assert = require('node:assert/strict');
module.exports = async ({ cli, agent, cliRoot, parentId, work, app }) => {
  await cli('collection create --file examples/material.json --confirm-schema t_ai_test_material');
  const r = await cli('collection create --file examples/material.json --confirm-schema t_ai_test_material');
  assert.equal(r.status, 'unchanged');
  const name = 't_ai_test_material';
  await require('./schema.cjs')({ cli, app });
  await require('./workspace.cjs')({ cli, app, cliRoot, agent, parentId, work });
  await require('./linked-sample.cjs')({ cli, app, cliRoot, work, parentId });
  // 在隔离的 1.7 主数据源验证分类关联，以表名而非内部 key 定位。
  const file = require('node:path').join(work, 'categories.json');
  const peer = 't_ai_test_batch';
  const untouched = 't_ai_test_unchanged';
  for (const table of [peer, untouched]) {
    // 兼容基座独有的 SQLite 样例，业务实例不运行此测试。
    await app.db.getRepository('collections').create({
      values: {
        name: table,
        title: table,
        fields: [{ name: 'id', type: 'bigInt', primaryKey: true, autoIncrement: true }],
      },
      context: { action: { params: {} } },
    });
  }
  const setPlan = (groups) => require('node:fs').writeFileSync(file, JSON.stringify({ groups }));
  const list = () => cli('collection list --with-fields');
  const snapshot = await list();
  const original = snapshot.collections.find((t) => t.name === name);
  assert.ok(original.fields.length);
  const ddl = [];
  let captured = 0;
  app.db.sequelize.addHook('afterQuery', 'checkCategoryDDL', (_options, query) => {
    if (query.sql) captured++;
    if (/^\s*(ALTER |DROP |CREATE )/i.test(query.sql || '')) ddl.push(query.sql.slice(0, 110));
  });
  setPlan([
    { name: '临时分类', collections: [name, peer] },
    { name: '第二分类', collections: [untouched] },
  ]);
  const preview = await cli('collection categorize --dry-run', '--file', file);
  assert.equal(preview.status, 'preview');
  const grouped = await cli('collection categorize --expect ' + preview.before, '--file', file);
  assert.equal(grouped.status, 'verified');
  assert.equal((await cli('collection categorize --dry-run', '--file', file)).status, 'unchanged');
  const first = await list();
  assert.equal(first.categories.find((c) => c.name === '临时分类').total, 2);
  const categoryId = first.categories.find((c) => c.name === '临时分类').id;
  setPlan([
    { name: '物料分类', from: { id: categoryId, name: '临时分类' }, collections: [name] },
    { name: '第二分类', collections: [peer] },
  ]);
  const proposed = await cli('collection categorize --dry-run', '--file', file);
  const renamed = await cli('collection categorize --expect ' + proposed.before, '--file', file);
  assert.equal(renamed.status, 'verified');
  const now = await list();
  assert.deepEqual(now.collections.find((t) => t.name === name).categories, ['物料分类']);
  assert.deepEqual(now.collections.find((t) => t.name === peer).categories, ['第二分类']);
  assert.deepEqual(
    now.collections.find((t) => t.name === untouched),
    first.collections.find((t) => t.name === untouched),
  );
  for (const backup of [renamed.backup, grouped.backup]) {
    const restore = 'collection restore-categories --backup ' + backup;
    const rev = await cli(restore + ' --dry-run');
    assert.equal((await cli(restore + ' --expect ' + rev.before)).status, 'verified');
  }
  assert.deepEqual((await list()).collections, snapshot.collections);
  app.db.sequelize.removeHook('afterQuery', 'checkCategoryDDL');
  assert.ok(captured > 0, '未捕获测试库 SQL');
  assert.deepEqual(ddl, []);
  await cli(
    'field add --collection ' +
      name +
      ' --file examples/field.json --confirm-schema ' +
      name +
      '.purchaseDays',
  );
  await cli(
    'field update --collection ' +
      name +
      ' --field purchaseDays --title 采购周期天数 --confirm-schema ' +
      name +
      '.purchaseDays',
  );
  const build = 'page build --parent ' + parentId + ' --file examples/page.json';
  const res = await cli(build);
  const repeat = await cli(build);
  assert.equal(repeat.status, 'unchanged');
  const page = ' --page ' + res.page;
  const v = await cli('page verify' + page + ' --file examples/page.json');
  assert.equal(v.valid, true);
  assert.ok(v.changeLog.hidden && v.changeLog.last);
  assert.equal(v.tables[0].filters.length, 0);
  assert.deepEqual(v.tables[0].missingDefaults, []);
  const partial = await cli('page build --parent ' + parentId + ' --file examples/partial-page.json');
  const check = await cli('page verify --page ' + partial.page + ' --file examples/partial-page.json');
  assert.equal(check.valid, true);
  assert.deepEqual(check.missing, partial.missing);
  assert.deepEqual(
    check.missing.map((x) => x.item),
    ['supplierRating', 'supplierRating', 'supplierRating', '齐套分析', '同步生产订单'],
  );
  assert.equal(check.tables[0].actions.length, 6);
  assert.deepEqual(
    check.tables[0].columns.map((x) => x.field),
    ['code', 'name'],
  );
  const model = await cli('collection inspect --name ' + name);
  assert.ok(!model.fields.some((f) => f.name === 'supplierRating'));
  const block = ' --block ' + v.tables[0].uid;
  const a = page + block;

  const brand = 'filter add' + a + ' --field brand';
  const pre = await cli(brand + ' --dry-run');
  assert.equal(pre.status, 'preview');
  const v2 = await cli(brand + ' --expect ' + pre.before);
  assert.ok(v2.backup);
  assert.equal((await cli(brand)).status, 'unchanged');
  const undone = await cli('page restore' + page + ' --backup ' + v2.backup);
  assert.equal(undone.after, pre.before);
  const tests = [
    'filter configure --field status --after code',
    'filter add --field brand',
    'filter configure --field brand --before name',
    'filter remove --field brand',
    'table columns add --fields purchaseDays',
    'table columns update --field name --width 156 --fixed left --before code',
    'form validation --form create --field spec --required true',
    'form fields add --form edit --fields purchaseDays',
    'form layout --form edit --columns 3',
    'action configure --action edit --title 修改 --size small',
    'import configure --fields code,name,category,unit,status --unique code --duplicate skip',
    'export configure --fields code,name,brand --title 物料列表',
  ];
  for (const line of tests) {
    const r = await cli(line + a);
    assert.equal(r.status, 'verified');
    const r2 = await cli(line + a);
    assert.equal(r2.status, 'unchanged');
    if (r.reversible) {
      const restored = await cli('page restore' + page + ' --backup ' + r.backup);
      assert.equal(restored.after, r.before);
      await cli(line + a);
    }
  }
  const empty = await cli('page create --parent ' + parentId + ' --title 新页面 --key blank-test');
  const p2 = ' --page ' + empty.page;
  const log = (await cli('page inspect' + p2)).changeLog;
  assert.ok(log.hidden && log.last);
  const fill = 'page fill' + p2 + ' --file examples/page.json --note 填充物料列表';
  const filled = await cli(fill);
  assert.equal(filled.status, 'verified');
  assert.equal((await cli(fill)).status, 'unchanged');
  const populated = await cli('page verify' + p2 + ' --file examples/page.json');
  assert.ok(populated.valid);
  assert.deepEqual(populated.changeLog, log);
  assert.equal((await cli('page restore' + p2 + ' --backup ' + filled.backup)).after, filled.before);
  const add = 'block add --type table --collection ' + name + p2;
  await cli(add);
  await cli(add);
  const fresh = (await cli('page inspect' + p2)).tables[0];
  assert.deepEqual(fresh.missingDefaults, []);
  assert.equal(fresh.filters.length, 0);
  assert.equal(fresh.actions.length, 5);
  const id = fresh.uid;
  const a2 = p2 + ' --block ' + id;
  for (const line of [
    'filter add --field code',
    'block add --type filter',
    'filter add --field code --placement form',
    'filter add --field status --placement form',
    'table columns add --fields code,name',
    'action add --action create',
    'action add --action edit --fields code,name,brand',

    'action add --action import',
    'action add --action export --fields code,name,brand',
  ]) {
    assert.equal((await cli(line + a2)).status, 'verified');
    assert.equal((await cli(line + a2)).status, 'unchanged');
  }
  const summary = await cli('page verify' + p2);
  assert.equal(summary.tables[0].actions.find((x) => x.type === 'update').form.length, 3);
  assert.equal(summary.valid, true);
  const filterId = summary.tables[0].filters[0].uid;
  const moved = await cli('block layout' + a2 + ' --before ' + filterId);
  await cli('page restore' + p2 + ' --backup ' + moved.backup);
  // 先删查询区再恢复，再一次删除两个区块，对照原页完整指纹。
  const remove = 'block remove' + p2 + ' --block ';
  await assert.rejects(cli(remove + id + ' --dry-run'), /仍绑定/);
  for (const ids of [filterId, id + ',' + filterId]) {
    const cmd = remove + ids;
    const preview = await cli(cmd + ' --dry-run');
    assert.equal(preview.before, summary.fingerprint);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.removedBlocks.length, ids.split(',').length);
    const result = await cli(cmd + ' --expect ' + preview.before);
    assert.ok(result.reversible && result.backup);
    const current = await cli('page verify' + p2);
    assert.ok(current.valid);
    assert.equal(current.fingerprint, preview.after);
    assert.equal(current.tabs[0].uid, summary.tabs[0].uid);
    assert.equal(current.tables.length, ids === filterId ? 1 : 0);
    assert.deepEqual(current.changeLog, log);
    if (ids !== filterId) assert.equal(current.nodeCount, 5); // 页面、页签和页底日志的行、列、区块
    const restored = await cli('page restore' + p2 + ' --backup ' + result.backup);
    assert.equal(restored.after, summary.fingerprint);
  }
  console.log('ALL PASS');
};
