import { readFileSync } from 'node:fs';
const json = (file) =>
  JSON.parse(readFileSync(new URL('../examples/' + file + '.json', import.meta.url), 'utf8'));
export const col = (name, iface = 'input', type = 'string', options = []) => ({
  name,
  interface: iface,
  type,
  uiSchema: {
    title: name,
    ...(options.length ? { enum: options.map((value) => ({ value, label: value })) } : {}),
  },
});
export const choice = (name, ...values) => col(name, 'select', 'string', values);
export function models() {
  const order = json('schema/order'),
    line = json('schema/order-line'),
    material = json('material'),
    w = json('workspace');
  const orderKey = order.name,
    lineKey = line.name;
  order.fields.push(
    json('schema/order-items'),
    col('total', 'integer', 'integer'),
    col('year', 'integer', 'integer'),
    choice('source', 'normal', 'quick'),
    choice('review', 'approved', 'draft'),
  );
  line.fields.push(
    col('month'),
    col('score', 'decimal', 'decimal'),
    col('lineNo', 'integer', 'integer'),
    col('materialCode'),
    col('to', 'date', 'dateOnly'),
    col('from', 'date', 'dateOnly'),
    choice('review', 'approved', 'draft'),
    choice('enable', 'open', 'closed'),
    choice('level', 'none', 'assisted', 'full'),
    choice('access', 'off', 'supervised', 'allowed'),
  );
  const byName = { [orderKey]: order, [lineKey]: line, [material.name]: material };
  const plugins = ['block-table', 'high-performance-table', 'action-export-pro', 'file-manager'];
  const calls = {};
  const api = {
    target: { url: 'http://localhost/demo', prefix: 't_ai_test_', root: '17' },
    async collection(name) {
      calls[name] = (calls[name] || 0) + 1;
      if (!byName[name]) throw Error('未知测试表 ' + name);
      return byName[name];
    },
    async plugins() {
      calls.plugins = (calls.plugins || 0) + 1;
      return plugins;
    },
  };
  const config = {
    table: 'lines',
    action: '查看记录',
    title: '分级矩阵',
    axis: '采购单',
    source: '登记明细',
    empty: '暂无记录',
    unit: '张',
    code: 'title',
    time: 'createdAt',
    start: 'from',
    end: 'to',
    approval: 'review',
    reviewed: 'approved',
    status: 'enable',
    active: 'open',
    value: 'level',
    levels: ['none', 'assisted', 'full'],
    row: {
      relation: 'assocOrder',
      name: 'code',
      code: 'code',
      conditions: [{ field: 'review', eq: 'approved' }],
    },
    col: { relation: 'assocMaterial', name: 'name', code: 'code', conditions: [] },
  };
  const matrix = {
    view: 'workspace',
    key: 'matrix-test',
    main: 'lines',
    title: '矩阵',
    collection: lineKey,
    tables: { lines: w.tables.lines },
    matrices: [config],
  };
  return { api, byName, calls, w, order, line, material, config, matrix, plugins };
}
export function data(overrides = {}) {
  return {
    id: 1,
    from: '2021-12-01',
    to: '2099-12-31',
    review: 'approved',
    enable: 'open',
    title: 'S-1',
    level: 'full',
    createdAt: '2022-01-01',
    assocOrder: { id: 1, code: 'A1', review: 'approved' },
    assocMaterial: { id: 2, code: 'B2', name: '物料B' },
    ...overrides,
  };
}
