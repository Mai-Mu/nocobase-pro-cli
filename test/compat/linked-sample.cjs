const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 用独立的内存测试表验证一张单头与一行明细。已有的测试资料和业务表都不更新。
module.exports = async ({ cli, app, cliRoot, work, parentId }) => {
  const pref = 't_ai_test_draft',
    line = pref + '_line';
  const file = path.join(work, 'linked.json');
  const example = (name) =>
    JSON.parse(
      fs
        .readFileSync(path.join(cliRoot, 'examples', name + '.json'), 'utf8')
        .replaceAll('t_ai_test_order', pref)
        .replaceAll('t_ai_test_f_order', 't_ai_test_f_draft'),
    );
  const save = (obj) => fs.writeFileSync(file, JSON.stringify(obj));
  for (const [name, target] of [
    ['order', pref],
    ['order-line', line],
    ['order-items', pref + '.assocItems'],
  ]) {
    const cmd = name === 'order-items' ? 'field add --collection ' + pref : 'collection create';
    save(example('schema/' + name));
    const preview = await cli(cmd + ' --dry-run', '--file', file);
    assert.equal(
      (await cli(cmd + ' --confirm-schema ' + target + ' --expect ' + preview.before, '--file', file)).status,
      'verified',
    );
  }
  const material = await app.db
    .getRepository('t_ai_test_material')
    .create({ values: { name: '演示物料', code: 'TEST-DEMO-MATERIAL', category: 'raw', unit: 'pcs' } });
  const ws = example('workspace');
  ws.key = 'linked-example';
  ws.title = '明细样例核对';
  save(ws);
  const page = (await cli('page create --parent ' + parentId + ' --title 明细样例核对 --key example-link'))
    .page;
  const target = ' --root ' + parentId + ' --page ' + page;
  const plan = await cli('page fill' + target + ' --dry-run', '--file', file);
  const savedPage = await cli('page fill' + target + ' --expect ' + plan.before, '--file', file);
  assert.equal(savedPage.nextCheck.page, page);
  assert.equal(savedPage.nextCheck.samples, true);
  const beforeRows = await cli('page verify' + target + ' --samples', '--file', file);
  assert.equal(beforeRows.valid, true);
  assert.equal(beforeRows.samples.needsSample, 2);
  const block = (await cli('sample inspect' + target)).blocks[0];
  assert.equal(block.status, 'needs-sample');
  const options = 'sample ensure' + target + ' --block ' + block.block;
  save(example('records/linked'));
  const pre = await cli(options + ' --dry-run', '--file', file);
  assert.equal(pre.status, 'preview');
  assert.equal(await app.db.getRepository(pref).count(), 0);
  const result = await cli(options + ' --expect ' + pre.before, '--file', file);
  assert.equal(result.status, 'verified');
  assert.match(result.code, /^PO-/);
  assert.ok(result.detailId);
  const item = await app.db
    .getRepository(line)
    .findOne({ filterByTk: result.detailId, appends: ['assocMaterial', 'assocOrder'] });
  assert.equal(String(item.get('assocMaterial').get('id')), String(material.get('id')));
  assert.equal(String(item.get('assocOrder').get('id')), String(result.id));
  assert.equal((await cli(options + ' --expect ' + pre.before, '--file', file)).status, 'unchanged');
  assert.equal(await app.db.getRepository(pref).count(), 1);
  assert.equal(await app.db.getRepository(line).count(), 1);
  const final = await cli('page verify' + target + ' --samples');
  assert.equal(final.samples.needsSample, 0);
  assert.equal(final.samples.skipped, 1);
  console.log('自动编号单头、测试资料引用、明细标记与重复执行核对通过');
};
