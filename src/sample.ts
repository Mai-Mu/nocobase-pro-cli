import { type Obj, type Opt, ensure, ident, readJson, scope, sha, stable } from './config.js';
import type { Api } from './http.js';
import { matchesScope } from './pages/query.js';
import { linkedSample, guardSampleFlows, verifyLinked, resolvePopup } from './sample-linked.js';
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
  tableScope,
} from './tree.js';

function validateValues(m: Obj, values: Obj) {
  ensure(values && typeof values === 'object' && !Array.isArray(values), '需要一行测试值');
  ensure(
    ['general', 'order', 'order-detail'].includes(m.template) &&
      !m.view &&
      field(m, 'id').primaryKey &&
      (!m.filterTargetKey || m.filterTargetKey === 'id'),
    '样例只支持以 id 为主键的普通业务表、单头和明细',
  );
  const approval = m.fields.find((f: Obj) => f.name === 'approvalStatus');
  if (approval)
    ensure(
      values.approvalStatus === 'UNREVIEWED' ||
        (values.approvalStatus === '暂存稿' &&
          approval.defaultValue === '暂存稿' &&
          approval.interface === 'select' &&
          approval.uiSchema?.enum?.some((v: Obj) => v.value === '暂存稿')),
      '测试单据只能待审核，或使用当前表明确配置的默认暂存稿',
    );
  for (const [key, value] of Object.entries(values)) {
    const f = field(m, key);
    ensure(
      !f.target &&
        !f.primaryKey &&
        !f.autoIncrement &&
        !m.fields.some((rel: Obj) => rel.type === 'belongsTo' && rel.foreignKey === key) &&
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
}

function sampleValues(m: Obj, input: Obj) {
  const { values, marker } = input;
  validateValues(m, values);
  const key = ident(marker, '测试标记字段');
  ensure(
    typeof values[key] === 'string' && /^TEST-[A-Za-z0-9_-]+$/.test(values[key]),
    '请使用 TEST- 开头的唯一测试标记',
  );
  return { [key]: { $eq: values[key] } };
}

type SamplePage = { route: Obj; schema: Obj };
function checkSamplePage(api: Api, page: SamplePage, o: Opt) {
  const p = api.target;
  ensure(p.mode === 'sandbox' && p.alias === o.env, '样例仅允许指定测试沙箱');
  guardParent(p, page.route.parentId);
}

function sampleScope(api: Api, page: SamplePage, block: Obj) {
  const name = modelName(block),
    props = block['x-decorator-props'];
  guardModel(api.target, name);
  ensure(
    props.dataSource === 'main' &&
      props.action === 'list' &&
      !props.association &&
      !props.resource &&
      (!props.rowKey || props.rowKey === 'id'),
    '仅支持主库独立列表',
  );
  const base = { page: uid(page.schema), block: uid(block), collection: name };
  const hasPopup = tableScope(child(block, 'HighPerformanceTable')).some(
    (n) =>
      deco(n) === 'DetailsBlockProvider' ||
      ['Action.Container', 'Action.Drawer', 'Action.Modal'].includes(component(n)),
  );
  const filter = props.params?.filter ?? {};
  return { base, filter, hasPopup };
}

/** 一次检查所有弹窗的固定范围。仅取一行 ID 判断可见性，不输出 ID、字段值或查询条件。 */
export async function inspectSamples(api: Api, page: SamplePage, o: Opt) {
  checkSamplePage(api, page, o);
  const scopes = new Map<string, boolean>();
  const blocks: Obj[] = [];
  for (const block of tables(page.schema)) {
    let target: ReturnType<typeof sampleScope>;
    try {
      target = sampleScope(api, page, block);
    } catch (error) {
      blocks.push({
        block: uid(block),
        status: 'skipped',
        reason: error instanceof Error ? error.message : '表格范围不可用',
      });
      continue;
    }
    const { base, filter, hasPopup } = target;
    if (!hasPopup || stable(filter).includes('{{')) {
      blocks.push({
        ...base,
        status: 'skipped',
        reason: hasPopup ? '动态范围需从来源行打开' : '没有行详情或二级弹窗',
      });
      continue;
    }
    const key = stable([base.collection, filter]);
    if (!scopes.has(key)) {
      const rows = await api.request(base.collection + ':list', { fields: ['id'], filter, pageSize: 1 });
      ensure(Array.isArray(rows), '读取样例范围失败');
      scopes.set(key, rows.length > 0);
    }
    blocks.push({ ...base, status: scopes.get(key) ? 'unchanged' : 'needs-sample' });
  }
  const needsSample = blocks.filter((b) => b.status === 'needs-sample').length;
  const skipped = blocks.filter((b) => b.status === 'skipped').length;
  return { page: uid(page.schema), queries: scopes.size, needsSample, skipped, blocks };
}

/** 配置写完后只提示下一步，避免给页面保存额外附加数据查询或写入。 */
export function sampleReminder(api: Api, result: Obj, root?: string) {
  if (api.target.mode !== 'sandbox' || result.status !== 'verified' || !result.page) return result;
  return {
    ...result,
    nextCheck: {
      command: 'page verify',
      env: api.target.alias,
      page: result.page,
      root: api.target.root ?? root,
      samples: true,
      guidance:
        '使用 --samples 检查整页。仅对本次搭建、带弹窗且固定范围为空的列表用 sample ensure 补一条，并打开详情。动态范围从来源行验收。',
    },
  };
}

/** 仅用于已授权沙箱的空列表。表单和详情依赖主记录，表头与唯一明细一次提交。 */
export async function ensureSample(
  api: Api,
  page: SamplePage,
  o: Opt,
  create: (name: string, values: Obj) => Promise<Obj>,
) {
  checkSamplePage(api, page, o);
  const p = api.target;
  const block = one(
    tables(page.schema).filter((n) => uid(n) === o.block),
    '目标表格',
  );
  const { base, filter: scopeFilter, hasPopup } = sampleScope(api, page, block);
  const name = base.collection;
  if (!hasPopup) return { ...base, status: 'skipped', reason: '没有行详情或二级弹窗' };
  const dynamic = stable(scopeFilter).includes('{{');
  // 当前行弹窗只为整张空表补样，不能因切换来源单据重复造单。
  const initialFilter = dynamic ? {} : scopeFilter;
  const list = async (table: string, where: Obj) => {
    const rows = await api.request(table + ':list', { fields: ['id'], filter: where, pageSize: 2 });
    ensure(Array.isArray(rows), '读取样例范围失败');
    return rows;
  };
  const existing = {
    ...base,
    status: 'unchanged',
    reason: dynamic ? '业务表已有数据，请从对应来源行核对' : '当前固定范围已有数据',
  };
  if ((await list(name, initialFilter)).length) return existing;
  ensure(!dynamic || o.file, '动态数据范围需要带来源测试标记的关联样例文件');
  if (!o.file && o['dry-run']) return { ...base, status: 'needs-sample', reason: '有详情或二级弹窗且无数据' };
  const input = readJson(o.file);
  ensure(
    input?.collection === name &&
      Object.keys(input).every((k) =>
        [
          'collection',
          'marker',
          'values',
          'parent',
          'detail',
          'references',
          'group',
          'current',
          'history',
          'ancestor',
          'inherit',
        ].includes(k),
      ),
    '样例定义与目标列表不符',
  );
  const m = await api.collection(name);
  ensure(
    dynamic
      ? input.current && input.references
      : input.current === undefined && input.ancestor === undefined && input.history === undefined,
    '来源样例仅适用于当前行弹窗',
  );
  ensure(input.inherit === undefined || input.references, '继承字段缺少来源资料');
  const linked = ['detail', 'references', 'group'].some((k) => Object.hasOwn(input, k));
  ensure(!linked || input.parent === undefined, '关联样例与反向创建单头不能同时使用');
  const source = dynamic ? await resolvePopup(api, page.schema, block, input, m) : undefined;
  const verified = linked ? await linkedSample(api, block, m, input, validateValues, source) : undefined;
  const filter = source ? source.filter(verified!.record) : scopeFilter;
  const marker = verified?.filter ?? sampleValues(m, input);
  let target = name,
    body = verified?.body ?? input.values,
    record = verified?.record ?? body;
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
  if (linked || body.approvalStatus === '暂存稿' || input.values?.approvalStatus === '暂存稿')
    await guardSampleFlows(api, [
      ...new Set([name, target, ...(verified?.detail ? [verified.detail.name] : [])]),
    ]);
  const before = sha(stable([scope(p), base, revision(page.schema), input, target, body]));
  const result = {
    ...base,
    target,
    before,
    marker: verified?.marker ?? input.values[input.marker],
    ...(verified && {
      links: verified.edges.map((e) => e.path),
      detail: verified.detail?.name,
      approval: body.approvalStatus,
      ...(source && { current: input.current, history: input.history === true }),
    }),
    rows: 1,
    withParent: !!parent,
  };
  if (o['dry-run']) return { ...result, status: 'preview' };
  ensure(o.expect === before, '页面或样例已变化，请重新预览');
  if ((await list(name, initialFilter)).length) return existing;
  const saved = await create(target, body);
  const finalScope = { $and: [filter, marker] };
  if (verified) return { ...result, ...(await verifyLinked(api, m, verified, finalScope, saved)) };
  const rows = await list(name, finalScope);
  ensure(rows.length === 1 && rows[0].id != null, '已提交，但未查到唯一可见样例，请核对后再操作');
  return { ...result, status: 'verified', id: rows[0].id, ...(parent ? { parentId: saved?.id } : {}) };
}
