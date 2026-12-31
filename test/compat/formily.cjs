const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
module.exports = async function (fromWorkspace) {
  const { Schema } = fromWorkspace('@formily/json-schema');
  const { createForm } = fromWorkspace('@formily/core');
  const { models, data } = await import('../workspace-fixture.mjs');
  const { formRows } = await import('../../dist/pages/forms.js');
  const { workspacePage } = await import('../../dist/pages/workspace.js');
  const { walk, component, uid } = await import('../../dist/tree.js');
  const { api, matrix, order, line, plugins } = models();
  const ctx = { api, plugins, missing: [] };
  const head = await formRows(
    ctx,
    order,
    {
      rows: [
        [
          { path: 'year', initial: 'year' },
          { path: 'total', count: 'assocItems.title' },
        ],
      ],
      lines: [
        {
          path: 'assocItems',
          columns: [
            { path: 'lineNo', index: true },
            'level',
            {
              path: 'score',
              range: [0, 100],
              requiredWhen: { field: 'level', values: ['assisted', 'full'] },
            },
            { path: 'month', month: true, yearField: 'year' },
            'title',
            'assocMaterial',
            { path: 'materialCode', copy: 'assocMaterial.code', locked: true },
          ],
        },
      ],
    },
    'create',
  );
  const fields = await formRows(
    ctx,
    line,
    {
      rows: [
        ['from', { path: 'to', notBefore: 'from' }],
        [
          'assocMaterial',
          {
            path: 'materialCode',
            copy: 'assocMaterial.code',
            lockIfCopied: { field: 'enable', value: 'open' },
          },
        ],
        [
          'level',
          {
            path: 'access',
            map: { source: 'level', values: { none: 'off', assisted: 'supervised', full: 'allowed' } },
          },
        ],
        ['enable', { path: 'title', requiredWhen: { field: 'enable', values: ['open'] } }],
      ],
    },
    'create',
  );
  assert.deepEqual(ctx.missing, []);
  function fromRows(rows, key) {
    const item = walk({ properties: rows }).find((x) => x['x-collection-field']?.endsWith('.' + key));
    assert.ok(item, '缺少' + key);
    return new Schema(item).toFieldProps();
  }
  const form = createForm();
  const field = (rows, key, basePath = '') =>
    form.createField({ ...fromRows(rows, key), name: key, basePath });
  const year = field(head, 'year');
  assert.equal(year.value, new Date().getFullYear());
  const items = form.createArrayField({ ...fromRows(head, 'assocItems'), name: 'assocItems' });
  const total = field(head, 'total');
  items.setValue([{ title: ' ' }, { title: 'X' }]);
  assert.equal(total.value, 1);
  const row = field(head, 'title', 'assocItems.0');
  await row.onInput('Y');
  assert.equal(total.value, 2);
  await row.onInput('   ');
  assert.equal(total.value, 1);
  assert.equal(field(head, 'lineNo', 'assocItems.1').value, 2);
  const month = field(head, 'month', 'assocItems.0');
  const invalid = async (f, v) => {
    try {
      await f.onInput(v);
      await f.validate();
    } catch (e) {
      if (!Array.isArray(e)) throw e;
    }
    return f.errors.map((e) => e.messages.join(' ')).join(' ');
  };
  assert.match(await invalid(month, '1901-01'), /所选年度/);
  assert.match(await invalid(month, year.value + '-13'), /YYYY/);
  assert.equal(await invalid(month, year.value + '-12'), '');
  const material = field(head, 'assocMaterial', 'assocItems.1');
  const code = field(head, 'materialCode', 'assocItems.1');
  await material.onInput({ id: 81, code: 'M81' });
  assert.equal(code.value, 'M81');
  await material.onInput({ id: 82, code: 'M82' });
  assert.equal(code.value, 'M82');
  assert.equal(items.value[0].materialCode, undefined);
  const kind1 = field(head, 'level', 'assocItems.0'),
    kind2 = field(head, 'level', 'assocItems.1');
  const score1 = field(head, 'score', 'assocItems.0'),
    score2 = field(head, 'score', 'assocItems.1');
  await kind1.onInput('full');
  await kind2.onInput('none');
  assert.equal(score1.required, true);
  assert.equal(score1.componentProps.placeholder, '必填');
  assert.equal(score2.required, false);
  assert.equal(score2.componentProps.placeholder, '选填');
  assert.notEqual(await invalid(score1, undefined), '');
  assert.equal(await invalid(score1, 0), '');
  assert.notEqual(await invalid(score1, 101), '');
  await kind1.onInput('none');
  assert.equal(score1.required, false);
  assert.equal(await invalid(score1, undefined), '');
  const start = field(fields, 'from'),
    end = field(fields, 'to');
  start.setValue('2026-04-01');
  assert.match(await invalid(end, '2026-03-31'), /不能早于/);
  assert.equal(await invalid(end, '2026-04-01'), '');
  const level = field(fields, 'level'),
    access = field(fields, 'access');
  await level.onInput('assisted');
  assert.equal(access.value, 'supervised');
  const enabled = field(fields, 'enable'),
    title = field(fields, 'title');
  await enabled.onInput('open');
  assert.equal(title.required, true);
  const lookup = field(fields, 'assocMaterial'),
    linkedCode = field(fields, 'materialCode');
  assert.equal(linkedCode.disabled, true);
  await lookup.onInput({ id: 88, code: 'M88' });
  assert.equal(linkedCode.value, 'M88');
  assert.equal(linkedCode.disabled, true);
  await lookup.onInput({ id: 89, code: '' });
  assert.equal(linkedCode.disabled, false);
  await enabled.onInput('closed');
  assert.ok(!title.required);
  assert.equal(linkedCode.disabled, false);
  const { plan } = await workspacePage(api, matrix, 'page1');
  const nodes = walk(plan.schema),
    [html, download] = nodes.filter((v) => component(v) === 'Markdown.Void');
  const display = createForm({ readPretty: true });
  const list = display.createArrayField({
    ...new Schema(html).toFieldProps(),
    basePath: 'matrix',
    name: 'list',
  });
  const exportField = display.createVoidField({
    ...new Schema(download).toFieldProps(),
    basePath: 'matrix',
    name: 'download',
  });
  assert.match(list.componentProps.content, /暂无记录/);
  const sample = [data({ assocMaterial: { id: 2, code: 'B2', name: '物料 & 商品' } })];
  display.query(/\.list$/).forEach((x) => x.setValue(sample));
  assert.match(list.componentProps.content, /物料 &#38; 商品/);
  assert.match(list.componentProps.content, /filterbytk\/1/);
  assert.ok(
    list.componentProps.content.includes(uid(nodes.find((n) => n['x-action'] === 'customize:popup'))),
  );
  assert.match(exportField.componentProps.content, /data:text\/csv/);
  display.query(/\.list$/).forEach((x) => x.setValue([]));
  assert.match(list.componentProps.content, /暂无记录/);
  assert.equal(exportField.componentProps.content, '');
  console.log('Formily 表单联动、明细序号、按内容计数、年月与日期校验、只读矩阵及导出均通过');
};
if (require.main === module)
  module.exports(createRequire(path.resolve(process.argv[2], 'package.json'))).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
