import { type Obj, type Opt, ensure, ident, readJson, scope, sha, stable } from './config.js';
import type { Api } from './http.js';
import { matchesScope } from './pages/query.js';
import {
  child,
  component,
  deco,
  field,
  guardModel,
  guardParent,
  modelName,
  one,
  revision,
  tables,
  uid,
  walk,
} from './tree.js';

function sampleValues(m: Obj, input: Obj) {
  const { values, marker } = input;
  ensure(values && typeof values === 'object' && !Array.isArray(values), '需要一行测试值');
  ensure(
    ['general', 'order', 'order-detail'].includes(m.template) &&
      !m.view &&
      field(m, 'id').primaryKey &&
      (!m.filterTargetKey || m.filterTargetKey === 'id'),
    '样例只支持以 id 为主键的普通业务表、单头和明细',
  );
  if (m.fields.some((f: Obj) => f.name === 'approvalStatus'))
    ensure(values.approvalStatus === 'UNREVIEWED', '测试单据只能待审核');
  for (const [key, value] of Object.entries(values)) {
    const f = field(m, key);
    ensure(
      !f.target &&
        !f.primaryKey &&
        !f.autoIncrement &&
        !['createdAt', 'updatedAt', 'createdById', 'updatedById', 'deletedAt', 'id', 'syncFlag'].includes(
          key,
        ) &&
        [
          'input',
          'textarea',
          'integer',
          'decimal',
          'number',
          'percent',
          'date',
          'datetime',
          'datetimeNoTz',
          'checkbox',
          'select',
          'radio',
        ].includes(f.interface),
      '样例只允许填写普通业务字段 ' + key,
    );
    ensure(
      (typeof value === 'string' && !value.includes('{{')) ||
        typeof value === 'boolean' ||
        Number.isFinite(value),
      '样例字段只支持常量',
    );
    if (f.uiSchema?.enum?.length)
      ensure(
        f.uiSchema.enum.some((e: Obj) => e.value === value),
        '样例选项无效 ' + key,
      );
  }
  const key = ident(marker, '测试标记字段');
  ensure(
    typeof values[key] === 'string' && /^TEST-[A-Za-z0-9_-]+$/.test(values[key]),
    '请使用 TEST- 开头的唯一测试标记',
  );
  return { [key]: { $eq: values[key] } };
}

/** 仅用于已授权沙箱的空列表。表单和详情依赖主记录，表头与唯一明细一次提交。 */
export async function ensureSample(
  api: Api,
  page: { route: Obj; schema: Obj },
  o: Opt,
  create: (name: string, values: Obj) => Promise<Obj>,
) {
  const p = api.target;
  ensure(p.mode === 'sandbox' && p.alias === o.env, '样例仅允许指定测试沙箱');
  guardParent(p, page.route.parentId);
  const block = one(
    tables(page.schema).filter((n) => uid(n) === o.block),
    '目标表格',
  );
  const name = modelName(block),
    props = block['x-decorator-props'];
  guardModel(p, name);
  ensure(
    props.dataSource === 'main' &&
      props.action === 'list' &&
      !props.association &&
      !props.resource &&
      (!props.rowKey || props.rowKey === 'id'),
    '仅支持主库独立列表',
  );
  const base = { page: uid(page.schema), block: uid(block), collection: name };
  const hasPopup = walk(child(block, 'HighPerformanceTable')).some(
    (n) =>
      deco(n) === 'DetailsBlockProvider' ||
      ['Action.Container', 'Action.Drawer', 'Action.Modal'].includes(component(n)),
  );
  if (!hasPopup) return { ...base, status: 'skipped', reason: '没有行详情或二级弹窗' };
  const filter = props.params?.filter ?? {};
  ensure(!stable(filter).includes('{{'), '动态数据范围不能自动补样例');
  const list = async (table: string, where: Obj) => {
    const rows = await api.request(table + ':list', { fields: ['id'], filter: where, pageSize: 2 });
    ensure(Array.isArray(rows), '读取样例范围失败');
    return rows;
  };
  const existing = { ...base, status: 'unchanged', reason: '当前固定范围已有数据' };
  if ((await list(name, filter)).length) return existing;
  if (!o.file && o['dry-run']) return { ...base, status: 'needs-sample', reason: '有详情或二级弹窗且无数据' };
  const input = readJson(o.file);
  ensure(
    input?.collection === name &&
      Object.keys(input).every((k) => ['collection', 'marker', 'values', 'parent'].includes(k)),
    '样例定义与目标列表不符',
  );
  const m = await api.collection(name);
  const marker = sampleValues(m, input);
  let target = name,
    body = input.values,
    record = body;
  const parent = input.parent;
  if (parent !== undefined) {
    ensure(
      parent && Object.keys(parent).every((k) => ['relation', 'children', 'marker', 'values'].includes(k)),
      '单头定义无效',
    );
    const ref = field(m, parent.relation);
    ensure(
      ref.type === 'belongsTo' &&
        ref.target !== name &&
        ref.targetKey === 'id' &&
        ref.foreignKey &&
        !(ref.foreignKey in body),
      '单头关联无效或已指定单头',
    );
    target = ref.target;
    guardModel(p, target);
    const head = await api.collection(target),
      inverse = field(head, parent.children);
    ensure(
      inverse.type === 'hasMany' &&
        inverse.target === name &&
        inverse.foreignKey === ref.foreignKey &&
        (!inverse.sourceKey || inverse.sourceKey === 'id'),
      '单头与明细关系不匹配',
    );
    const headMarker = sampleValues(head, parent);
    ensure(!(await list(target, headMarker)).length, '测试单头已存在，请核对原记录');
    record = { ...body, [parent.relation]: parent.values };
    body = { ...parent.values, [parent.children]: [body] };
  }
  ensure(matchesScope(filter, record), '样例不满足固定范围或包含暂未支持的条件');
  ensure(!(await list(name, marker)).length, '测试标记已存在，请核对原记录');
  const before = sha(stable([scope(p), base, revision(page.schema), input, target, body]));
  const result = {
    ...base,
    target,
    before,
    marker: input.values[input.marker],
    rows: 1,
    withParent: !!parent,
  };
  if (o['dry-run']) return { ...result, status: 'preview' };
  ensure(o.expect === before, '页面或样例已变化，请重新预览');
  if ((await list(name, filter)).length) return existing;
  const saved = await create(target, body);
  const rows = await list(name, { $and: [filter, marker] });
  ensure(rows.length === 1 && rows[0].id != null, '已提交，但未查到唯一可见样例，请核对后再操作');
  return { ...result, status: 'verified', id: rows[0].id, ...(parent ? { parentId: saved?.id } : {}) };
}
