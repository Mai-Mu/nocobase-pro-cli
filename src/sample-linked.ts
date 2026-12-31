import { type Obj, ensure, ident, stable } from './config.js';
import type { Api } from './http.js';
import {
  field,
  findAction,
  tableScope,
  one,
  guardModel,
  tables,
  modelName,
  deco,
  actionNodes,
  actionType,
  child,
} from './tree.js';

type Edge = { path: string; id: string | number; many?: boolean };
type Linked = {
  record: Obj;
  body: Obj;
  edges: Edge[];
  marker: string;
  filter: Obj;
  detail?: { name: string; relation: string };
};
const isObject = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (obj: Obj, allowed: string[]) =>
  isObject(obj) && Object.keys(obj).every((k) => allowed.includes(k));
const validId = (value: unknown) =>
  typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === 'string' && /^[1-9]\d*$/.test(value);
const bound = (nodes: Obj[], m: Obj, k: string) =>
  one(
    nodes.filter((n) => n['x-collection-field'] === m.name + '.' + ident(k)),
    '新增表单字段 ' + m.name + '.' + k,
  );
const present = (value: unknown) => value != null && !(typeof value === 'string' && !value.trim());
// 既有测试资料可把标记放在名称括号内。匹配仍用原始完整值，预览只返回标记。
function referenceTag(value: unknown) {
  if (typeof value !== 'string' || value.length > 160 || /[{}\x00-\x1f]/.test(value)) return;
  const matches = [...value.matchAll(/(?:^|[^A-Za-z0-9_-])(TEST-[A-Za-z0-9_-]+)(?=$|[^A-Za-z0-9_-])/g)];
  if (matches.length === 1) return matches[0][1];
}
function belongsTo(m: Obj, key: string) {
  const ref = field(m, key);
  ensure(
    ref.type === 'belongsTo' &&
      ref.interface === 'm2o' &&
      (ref.targetKey ?? 'id') === 'id' &&
      ref.foreignKey &&
      ref.uiSchema?.['x-display'] !== 'hidden',
    '样例只支持指向 id 的多对一关联 ' + key,
  );
  ident(ref.foreignKey);
  return ref;
}

function visibleText(f: Obj) {
  return (
    ((f.interface === 'input' && f.type === 'string') || (f.interface === 'textarea' && f.type === 'text')) &&
    !f.target &&
    f.uiSchema?.['x-display'] !== 'hidden'
  );
}

const currentFilter = (name: string, id: string | number) => ({ $and: [{ [name]: { id: { $eq: id } } }] });
function parentTable(api: Api, schema: Obj, block: Obj, relation: Obj) {
  const owner = tables(schema)
    .filter((outer) => outer !== block && tables(child(outer, 'HighPerformanceTable')).includes(block))
    .at(-1);
  ensure(owner && modelName(owner) === relation.target, '来源必须为当前行所属表');
  guardModel(api.target, relation.target);
  const props = owner['x-decorator-props'];
  ensure(
    props.dataSource === 'main' &&
      props.action === 'list' &&
      !props.association &&
      !props.resource &&
      (!props.rowKey || props.rowKey === 'id'),
    '仅支持主库独立来源列表',
  );
  return owner;
}

// 只展开工作区的单一当前行变量。不求值任意变量，不把固定条件转成空条件。
export async function resolvePopup(api: Api, schema: Obj, block: Obj, input: Obj, m: Obj) {
  const name = ident(input.current);
  const ref = belongsTo(m, name);
  const owner = parentTable(api, schema, block, ref);
  const check = (node: Obj, key: string) =>
    ensure(
      stable(node['x-decorator-props']?.params?.filter) ===
        stable(currentFilter(key, '{{$nPopupRecord.id}}')),
      '仅支持以一个直接关联绑定当前行的弹窗',
    );
  check(block, name);
  ensure(isObject(input.references?.[name]) && input.group !== name, '需要当前行的唯一测试资料');
  let parentFilter = owner['x-decorator-props']?.params?.filter ?? {};
  if (stable(parentFilter).includes('{{')) {
    const a = input.ancestor;
    ensure(keys(a, ['relation', 'field', 'value']) && referenceTag(a.value), '二级来源需要上一级测试标记');
    const relation = ident(a.relation);
    check(owner, relation);
    const upper = belongsTo(await api.collection(ref.target), relation);
    const top = parentTable(api, schema, owner, upper);
    const topFilter = top['x-decorator-props']?.params?.filter ?? {};
    ensure(!stable(topFilter).includes('{{'), '最多支持两级来源');
    const root = await api.collection(upper.target);
    const label = field(root, ident(a.field));
    ensure(!root.view && field(root, 'id').primaryKey && visibleText(label), '上一级需按可见文本核对');
    const matches = await api.request(root.name + ':list', {
      fields: ['id', label.name],
      filter: { $and: [topFilter, { [label.name]: { $eq: a.value } }] },
      pageSize: 2,
    });
    ensure(
      Array.isArray(matches) &&
        matches.length === 1 &&
        validId(matches[0].id) &&
        matches[0][label.name] === a.value,
      '未定位唯一上一级来源',
    );
    parentFilter = currentFilter(relation, matches[0].id);
  } else ensure(input.ancestor === undefined, '单级来源不接受多余层级');
  return {
    name,
    parentFilter,
    filter: (record: Obj) => {
      ensure(validId(record[name]?.id), '未定位唯一来源记录');
      return currentFilter(name, record[name].id);
    },
  };
}

function sampleForm(block: Obj, m: Obj, input: Obj) {
  if (input.history === undefined) return tableScope(findAction(block, 'create'));
  // 追溯历史只能填已有的详情字段，不能伪造批准或操作轨迹。
  ensure(
    input.history === true &&
      input.current &&
      input.group &&
      !input.detail &&
      !input.inherit &&
      !m.fields.some((f: Obj) => f.name === 'approvalStatus') &&
      !actionNodes(block).some((n) =>
        ['create', 'update', 'destroy', 'importXlsx'].includes(actionType(n) ?? ''),
      ) &&
      ![...Object.keys(input.values ?? {}), ...Object.keys(input.references ?? {}), input.group].some((k) =>
        /approv|audit|review|submit|authoriz|post(ed|ing)|sync|operator|messag|notif|releas|effect|status/i.test(
          k,
        ),
      ) &&
      typeof input.marker === 'string' &&
      !input.marker.includes('.') &&
      visibleText(field(m, ident(input.marker))),
    '只读历史样例不能填写审核或生效信息',
  );
  return tableScope(
    one(
      tableScope(block).filter((n) => deco(n) === 'DetailsBlockProvider' && modelName(n) === m.name),
      '只读历史详情',
    ),
  );
}

// 只识别本工具生成的声明式条件，绝不求值页面脚本。动态条件无法确认就停止。
function validateForm(m: Obj, nodes: Obj[], data: Obj) {
  for (const n of nodes) {
    const key = n['x-collection-field'];
    if (!key?.startsWith(m.name + '.')) continue;
    const name = key.slice(m.name.length + 1);
    if (name.includes('.')) continue;
    if (n['x-visible'] !== undefined) {
      const match = /^\{\{ \$form\.values\["(\w+)"\]===("[^"\\]*") \}\}$/.exec(n['x-visible']);
      ensure(match, '不能确定字段可见性 ' + name);
      if (data[match[1]] !== JSON.parse(match[2])) {
        ensure(!Object.hasOwn(data, name), '样例不能填写隐藏字段 ' + name);
        continue;
      }
    }
    let required = n.required;
    if (typeof required === 'string') {
      const expr = /^\{\{ (\[[^\]]+\])\.includes\(\$form\.values\["(\w+)"\]\) \}\}$/.exec(required);
      ensure(expr, '不能确定条件必填 ' + name);
      required = JSON.parse(expr[1]).includes(data[expr[2]]);
    }
    for (const rule of [n['x-reactions']].flat()) {
      const expression = rule?.fulfill?.state?.required;
      if (!expression) continue;
      const dep = rule.dependencies?.[0],
        match = /^\{\{ (\[[^\]]+\])\.includes\(\$deps\[0\]\) \}\}$/.exec(expression);
      ensure(match && typeof dep === 'string' && /^\.\w+$/.test(dep), '不能确定明细必填条件 ' + name);
      required = required || JSON.parse(match[1]).includes(data[dep.slice(1)]);
    }
    if (required) ensure(present(data[name]), '新增表单缺少必填项 ' + key);
  }
}

// 限定到表单已声明的选择范围。组织只从所选测试资料继承，不能传组织 ID。
function selector(node: Obj, group?: string, parent?: Obj, header?: Obj) {
  const conditions = node['x-component-props']?.service?.params?.filter;
  const terms: Obj[] = [];
  if (conditions === undefined) return terms;
  ensure(keys(conditions, ['$and']) && Array.isArray(conditions.$and), '不支持的关联筛选范围');
  for (const term of conditions.$and) {
    const entry = one(Object.entries(term) as Obj[], '关联条件');
    const key = ident(entry[0]),
      test = entry[1];
    if (group && key === group && stable(test) === stable({ id: { $eq: '{{$nForm.' + group + '.id}}' } }))
      continue;
    const inherited =
      typeof test?.$eq === 'string' && /^\{\{\$nParentPopupRecord\.(\w+)\.id\}\}$/.exec(test.$eq);
    if (key === 'id' && inherited && keys(test, ['$eq'])) {
      const value = parent?.[inherited[1]]?.id;
      ensure(validId(value), '不能确定上级关联范围');
      terms.push({ id: { $eq: value } });
      continue;
    }
    const linked = typeof test?.id?.$eq === 'string' && /^\{\{\$nForm\.(\w+)\.id\}\}$/.exec(test.id.$eq);
    if (linked && keys(test, ['id']) && keys(test.id, ['$eq'])) {
      const value = header?.[linked[1]]?.id;
      ensure(validId(value), '不能确定单头关联范围 ' + key);
      terms.push({ [key]: { id: { $eq: value } } });
      continue;
    }
    ensure(
      keys(test, ['$eq', '$ne', '$notEmpty']) &&
        Object.keys(test).length === 1 &&
        Object.values(test).every(
          (v) =>
            typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && !v.includes('{{')),
        ),
      '无法核实关联选择范围 ' + key,
    );
    terms.push(term);
  }
  return terms;
}

export async function guardSampleFlows(api: Api, tables: string[]) {
  if (!(await api.plugins(true)).some((p) => p === '@nocobase/plugin-workflow' || p === 'workflow')) return;
  const flows = await api.request('workflows:list', {
    fields: ['id', 'type', 'config', 'enabled'],
    filter: { enabled: { $eq: true } },
    pageSize: 100,
  });
  ensure(Array.isArray(flows) && flows.length < 100, '无法核对全部启用流程，未提交样例');
  for (const flow of flows) {
    ensure(flow.enabled && isObject(flow.config), '无法核对流程配置，未提交样例');
    const source = flow.config.collection;
    ensure(
      !(flow.type === 'collection' && !source) &&
        !tables.some(
          (t) =>
            source === t || source === 'main:' + t || JSON.stringify(flow.config).includes('"' + t + '"'),
        ),
      '涉及启用中的工作流，请核对业务联动，未提交样例',
    );
  }
}

export async function linkedSample(
  api: Api,
  block: Obj,
  m: Obj,
  input: Obj,
  validate: (m: Obj, v: Obj) => void,
  source?: Awaited<ReturnType<typeof resolvePopup>>,
): Promise<Linked> {
  const form = sampleForm(block, m, input);
  const edges: Edge[] = [];
  const group = input.group === undefined ? undefined : ident(input.group);
  const groupField = group ? belongsTo(m, group) : undefined;
  let organization: string | number | undefined;
  if (group) bound(form, m, group);
  const models = new Map<string, Promise<Obj>>();
  const get = (name: string) => {
    guardModel(api.target, name);
    if (!models.has(name)) models.set(name, api.collection(name));
    return models.get(name)!;
  };
  const resolved = new Map<string, Obj>();
  const inheritance = input.inherit ?? {};
  ensure(isObject(inheritance) && Object.keys(inheritance).length <= 4, '继承定义无效');
  for (const [key, path] of Object.entries(inheritance)) {
    ensure(
      typeof path === 'string' &&
        /^\w+\.\w+$/.test(path) &&
        input.references?.[path.split('.')[0]] &&
        !input.references[key] &&
        key !== group,
      '只能继承已核对资料的单层关联',
    );
  }
  async function prepare(model: Obj, spec: Obj, nodes: Obj[], prefix: string, header?: Obj) {
    validate(model, spec.values);
    const body = { ...spec.values },
      record = { ...body };
    for (const key of Object.keys(body)) bound(nodes, model, key);
    const refs = spec.references === undefined ? {} : spec.references;
    ensure(isObject(refs) && Object.keys(refs).length <= 8, '样例关联定义不正确');
    const current = !prefix ? source?.name : undefined;
    const entries = Object.entries<Obj>(refs);
    if (current) entries.sort(([a], [b]) => Number(b === current) - Number(a === current));
    for (const [relation, s] of entries) {
      const ref = field(model, ident(relation)),
        ui = bound(nodes, model, relation);
      const many = ref.type === 'belongsToMany' && ref.interface === 'm2m';
      if (many) {
        ensure(
          !prefix &&
            !input.history &&
            ref.through &&
            ref.otherKey &&
            ref.foreignKey &&
            (ref.sourceKey ?? 'id') === 'id' &&
            (ref.targetKey ?? 'id') === 'id' &&
            ui['x-component-props']?.multiple === true &&
            ref.uiSchema?.['x-display'] !== 'hidden',
          '仅允许主表多对多引用一条已有测试资料',
        );
        guardModel(api.target, ref.through);
      } else belongsTo(model, relation);
      ensure(
        relation !== group && !Object.hasOwn(body, ref.foreignKey) && !Object.hasOwn(body, relation),
        '不能指定重复关联或外键 ' + relation,
      );
      ensure(
        keys(s, ['field', 'value', 'groupVia']) && referenceTag(s.value),
        '关联仅可精确匹配带 TEST- 标记的测试资料 ' + relation,
      );
      const target = await get(ref.target);
      const parts = typeof s.field === 'string' ? s.field.split('.').map((v: string) => ident(v)) : [];
      ensure(parts.length === 1 || parts.length === 2, '测试标记只支持可见文本或一层明细');
      const lines = parts.length === 2 ? field(target, parts[0]) : undefined;
      if (lines)
        ensure(
          lines.type === 'hasMany' &&
            lines.interface === 'o2m' &&
            (lines.sourceKey ?? 'id') === 'id' &&
            lines.foreignKey,
          '测试标记需来自一对多明细',
        );
      const owner = lines ? await get(lines.target) : target;
      const label = field(owner, parts.at(-1)!);
      ensure(
        !target.view && field(target, 'id').primaryKey && !owner.view && visibleText(label),
        '关联标记应为可见的测试文本 ' + relation,
      );
      const fields = ['id', s.field];
      const via = s.groupVia === undefined ? undefined : belongsTo(target, ident(s.groupVia));
      if (via)
        ensure(
          group &&
            header &&
            !target.fields.some((f: Obj) => f.name === group) &&
            validId(header[via.name]?.id) &&
            belongsTo(m, via.name).target === via.target &&
            Object.hasOwn(input.references ?? {}, via.name),
          '仅允许没有组织的明细从同一来源单据核对组织',
        );
      if (group) {
        ensure(
          belongsTo(via ? await get(via.target) : target, group).target === groupField!.target,
          '关联的组织来源与单头不一致',
        );
        fields.push((via ? via.name : group) + '.id');
      }
      const inherit = !prefix
        ? Object.entries<string>(inheritance).filter(([, path]) => path.startsWith(relation + '.'))
        : [];
      const parent = current ? record[current] : undefined;
      const inherited =
        !prefix &&
        current &&
        relation !== current &&
        typeof ui.default === 'string' &&
        /^\{\{\$nParentPopupRecord\.(\w+)\}\}$/.exec(ui.default);
      if (relation === current) {
        for (const k of Object.keys(refs)) {
          const def = bound(nodes, model, k).default;
          const match = typeof def === 'string' && /^\{\{\$nParentPopupRecord\.(\w+)\}\}$/.exec(def);
          if (match) {
            ensure(belongsTo(target, match[1]).target === belongsTo(model, k).target, '继承的目标表不一致');
            fields.push(match[1] + '.id');
          }
        }
      }
      for (const [key, path] of inherit) {
        const rel = belongsTo(m, key);
        const r = belongsTo(target, path.split('.')[1]);
        ensure(
          rel.target === r.target &&
            ['departments', 'o_orgs'].includes(rel.target) &&
            !selector(bound(form, m, key)).length,
          '只能继承同源场景下已有的部门或组织',
        );
        fields.push(r.name + '.id');
      }
      const terms = selector(ui, group, parent, header ?? record);
      if (via) terms.push({ [via.name]: { id: { $eq: header![via.name].id } } });
      if (relation === current && Object.keys(source!.parentFilter).length) terms.push(source!.parentFilter);
      const where = { [label.name]: { $eq: s.value } };
      const filter = { $and: [lines ? { [lines.name]: where } : where, ...terms] };
      const queryKey = stable([ref.target, fields, filter]);
      let row = resolved.get(queryKey);
      if (!row) {
        const rows = await api.request(ref.target + ':list', { fields, filter, pageSize: 2 });
        ensure(
          Array.isArray(rows) &&
            rows.length === 1 &&
            validId(rows[0].id) &&
            (lines
              ? Array.isArray(rows[0][lines.name]) &&
                rows[0][lines.name].filter((line: Obj) => line[label.name] === s.value).length === 1
              : rows[0][label.name] === s.value),
          '未找到唯一且符合新增表单选择范围的测试资料 ' + relation,
        );
        row = rows[0] as Obj;
        resolved.set(queryKey, row);
      }
      if (group) {
        if (via) ensure(String(row[via.name]?.id) === String(header![via.name].id), '明细与来源单据不一致');
        const org = (via ? header![via.name] : row)?.[group]?.id;
        ensure(
          validId(org) && (organization === undefined || String(organization) === String(org)),
          '关联测试资料缺少组织或组织不一致 ' + relation,
        );
        organization = org;
      }
      if (inherited)
        ensure(String(parent?.[inherited[1]]?.id) === String(row.id), '引用值与来源单据不一致 ' + relation);
      body[many ? relation : ref.foreignKey] = many ? [row.id] : row.id;
      record[relation] = many ? [row] : row;
      edges.push({ path: prefix + relation, id: row.id, ...(many && { many: true }) });
      for (const [key, path] of inherit) {
        const rel = belongsTo(m, key),
          id = row[path.split('.')[1]]?.id;
        ensure(validId(id) && !Object.hasOwn(body, rel.foreignKey), '无法继承测试资料的归属');
        body[rel.foreignKey] = id;
        record[key] = { id };
        edges.push({ path: key, id });
      }
    }
    return { body, record };
  }
  const { body, record } = await prepare(m, input, form, '');
  let detail: Linked['detail'];
  if (input.detail !== undefined) {
    const sub = input.detail;
    ensure(keys(sub, ['relation', 'values', 'references']), '只允许一行明细，不能嵌套创建其他数据');
    const rel = field(m, ident(sub.relation)),
      control = bound(form, m, rel.name);
    ensure(
      rel.type === 'hasMany' &&
        rel.interface === 'o2m' &&
        rel.target !== m.name &&
        (rel.sourceKey ?? 'id') === 'id' &&
        rel.foreignKey &&
        control['x-component-props']?.mode === 'SubTableV2' &&
        !control['x-disabled'],
      '仅允许在当前新增表单的可编辑 V2 子表创建一行',
    );
    const child = await get(rel.target);
    const reverse = one(
      child.fields.filter(
        (f: Obj) => f.type === 'belongsTo' && f.foreignKey === rel.foreignKey && f.target === m.name,
      ),
      '明细反向关联',
    );
    belongsTo(child, reverse.name);
    const nodes = tableScope(control);
    const line = await prepare(child, sub, nodes, rel.name + '.', record);
    ensure(
      !Object.hasOwn(line.body, rel.foreignKey) && !Object.hasOwn(line.body, reverse.name),
      '禁止覆盖明细归属',
    );
    validateForm(child, nodes, line.record);
    body[rel.name] = [line.body];
    record[rel.name] = [line.record];
    detail = { name: child.name, relation: rel.name };
  }
  if (group) {
    ensure(organization !== undefined && !Object.hasOwn(body, groupField!.foreignKey), '不能解析测试组织');
    record[group] = { id: organization };
    body[groupField!.foreignKey] = organization;
    edges.push({ path: group, id: organization });
  }
  ensure(detail || edges.length, '请提供明确的测试资料或一行明细');
  validateForm(m, form, record);
  const parts = typeof input.marker === 'string' ? input.marker.split('.').map((k: string) => ident(k)) : [];
  ensure(parts.length >= 1 && parts.length <= 2, '测试标记须在主表、一个关联或明细上');
  const [head, leaf] = parts;
  const origin = record[head],
    raw = leaf ? (Array.isArray(origin) ? origin[0]?.[leaf] : origin?.[leaf]) : origin;
  const marker = leaf && input.references?.[head]?.field === leaf ? referenceTag(raw) : raw;
  ensure(
    typeof marker === 'string' && /^TEST-[A-Za-z0-9_-]+$/.test(marker),
    '请使用 TEST- 开头的唯一测试标记',
  );
  const filter = leaf ? { [head]: { [leaf]: { $eq: raw } } } : { [head]: { $eq: raw } };
  return { body, record, marker, filter, edges, detail };
}

// 写入后用当前列表的固定范围和测试标记定位，并核对返回的同一主键、状态、关联和明细。
export async function verifyLinked(api: Api, m: Obj, plan: Linked, filter: Obj, saved: Obj) {
  const fields = ['id', ...plan.edges.map((e) => e.path + '.id')];
  if (plan.detail) fields.push(plan.detail.relation + '.id');
  const auto = m.fields.find(
    (f: Obj) => ['sequence', 'sequencev2'].includes(f.interface) && f.name === 'code',
  );
  if (auto) fields.push(auto.name);
  if (plan.body.approvalStatus !== undefined) fields.push('approvalStatus');
  const rows = await api.request(m.name + ':list', { fields, filter, pageSize: 2 });
  const msg = '已提交，回读不一致，请先核对原样例，勿重复创建';
  ensure(
    Array.isArray(rows) &&
      rows.length === 1 &&
      validId(rows[0].id) &&
      String(rows[0].id) === String(saved?.id),
    msg,
  );
  const row = rows[0];
  if (auto) ensure(present(row.code), msg);
  if (plan.body.approvalStatus !== undefined) ensure(row.approvalStatus === plan.body.approvalStatus, msg);
  let child: Obj | undefined;
  if (plan.detail) {
    const lines = row[plan.detail.relation];
    ensure(Array.isArray(lines) && lines.length === 1 && validId(lines[0].id), msg);
    child = lines[0];
  }
  for (const edge of plan.edges) {
    const [a, b] = edge.path.split('.');
    const value = b ? child?.[b] : row[a];
    if (edge.many) ensure(Array.isArray(value) && value.length === 1, msg);
    ensure(String((edge.many ? value[0] : value)?.id) === String(edge.id), msg);
  }
  return {
    status: 'verified',
    id: row.id,
    ...(auto ? { code: row.code } : {}),
    ...(child ? { detailId: child.id } : {}),
  };
}
