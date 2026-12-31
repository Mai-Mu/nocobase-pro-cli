const assert = require('node:assert/strict');
module.exports = async function ({ cli, app }) {
  async function apply(cmd, key) {
    const preview = await cli(cmd + ' --dry-run');
    assert.equal(preview.status, 'preview');
    const result = await cli(cmd + ' --expect ' + preview.before + ' --confirm-schema ' + key);
    assert.equal(result.status, 'verified');
    assert.equal((await cli(cmd + ' --dry-run')).status, 'unchanged');
  }
  await apply('collection create --file examples/schema/order.json', 't_ai_test_order');
  await apply('collection create --file examples/schema/order-line.json', 't_ai_test_order_line');
  await apply(
    'field add --collection t_ai_test_order --file examples/schema/order-items.json',
    't_ai_test_order.assocItems',
  );
  const order = await cli('collection inspect --name t_ai_test_order --definition');
  assert.equal(order.fields.find((f) => f.name === 'assocItems').foreignKey, 'orderId');
  const back = await cli('field inspect --collection t_ai_test_order_line --field assocOrder --definition');
  assert.ok(back.reverseKey);
  const repo = app.db.getRepository('t_ai_test_order');
  const time = '2026-01-02T08:30:00.000Z';
  const parent = await repo.create({ values: { date: '2026-01-02', occurredAt: time } });
  assert.match(parent.get('code'), /^PO-\d{4}-\d{3}$/);
  await app.db
    .getRepository('t_ai_test_order_line')
    .create({ values: { title: '测试项', orderId: parent.get('id') } });
  const loaded = await repo.findOne({ filterByTk: parent.get('id'), appends: ['assocItems', 'files'] });
  assert.equal(new Date(loaded.get('occurredAt')).toISOString(), time);
  assert.equal(loaded.get('date'), '2026-01-02');
  assert.equal(loaded.get('assocItems').length, 1);
  assert.equal(loaded.get('files').length, 0);
  const ids = await cli('collection lookup --name t_ai_test_order_line --field title --values 测试项,未建项');
  assert.deepEqual(
    ids.rows.map((r) => r.status),
    ['matched', 'notFound'],
  );
};
