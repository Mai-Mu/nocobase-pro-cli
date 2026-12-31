import { type Obj, type Profile, ensure, ident, sha, stable } from './config.js';
import { Api } from './http.js';
import { defaultFormLayout } from './template.cjs';
export const uid = (n: Obj): string => ident(n?.['x-uid'], '节点 UID');
export const deco = (n: Obj) => n['x-decorator'];
export const component = (n: Obj) => n['x-component'];
export const modelName = (n: Obj): string => n['x-decorator-props']?.collection;
export const entries = (n: Obj): [string, Obj][] =>
  Object.entries<Obj>(n.properties || {}).sort((a, b) => (a[1]['x-index'] ?? 0) - (b[1]['x-index'] ?? 0));
export const kids = (n: Obj) => entries(n).map((e) => e[1]);
export const walk = (n: Obj): Obj[] => [n, ...kids(n).flatMap(walk)];
// 自定义弹窗和详情页签可以包含不同数据表。新表格的绑定由其自身校验。
export function tableScope(n: Obj): Obj[] {
  return [
    n,
    ...kids(n)
      .filter((c) => deco(c) !== 'PerformanceTableProvider')
      .flatMap(tableScope),
  ];
}
const ownBindings = (n: Obj) => tableScope(n).filter((v) => v['x-collection-field']);
export function one(list: Obj[], what: string) {
  ensure(list.length === 1, what + (list.length ? ' 匹配多个，请明确目标' : ' 不存在'));
  return list[0];
}
export function byId(n: Obj, id: string) {
  return one(
    walk(n).filter((c) => uid(c) === id),
    '节点 ' + id,
  );
}
export function child(n: Obj, type: string) {
  return one(
    kids(n).filter((c) => component(c) === type),
    type,
  );
}
export function parent(root: Obj, n: Obj) {
  return one(
    walk(root).filter((c) => kids(c).includes(n)),
    '父节点',
  );
}
export function keyOf(p: Obj, n: Obj) {
  const pair = entries(p).find((it) => it[1] === n);
  ensure(pair, '目标节点已变化');
  return pair[0];
}
export const bindings = (n: Obj) => walk(n).filter((v) => v['x-collection-field']);
export const fieldName = (n: Obj): string => n['x-collection-field']?.split('.').slice(1).join('.');
export const columns = (n: Obj) =>
  kids(n).filter((c) => component(c) === 'TableV2.Column' && !c['x-action-column']);
// 关联列保留属性键上的路径。例如 sku.name 实际绑定的是 products.name。
export function bindingPath(container: Obj, n: Obj): string {
  const key = keyOf(parent(container, n), n);
  return key.includes('.') ? key : fieldName(n);
}
// 带详情弹窗的列还包含详情字段。列表只取列本身的绑定。
export const columnField = (n: Obj) => {
  const direct = kids(n).filter((x) => x['x-collection-field']);
  return one(direct.length ? direct : bindings(n), '列绑定');
};
export const columnName = (n: Obj) => bindingPath(n, columnField(n));
export const tables = (n: Obj) => walk(n).filter((c) => deco(c) === 'PerformanceTableProvider');
export const filterBlocks = (n: Obj, target: Obj) =>
  walk(n).filter(
    (c) =>
      deco(c) === 'FilterFormBlockProvider' && c['x-filter-targets']?.some((t: Obj) => t.uid === uid(target)),
  );
export const actions: Record<string, string> = {
  create: 'create',
  edit: 'update',
  import: 'importXlsx',
  export: 'export',
  filter: 'filter',
  formulaBlock: 'formulaBlock',
  columnSettings: 'columnSettings',
  defaultColumnOrder: 'defaultColumnOrder',
  refresh: 'refresh',
};
export const tableDefaults = [
  'filter',
  'formulaBlock',
  'columnSettings',
  'defaultColumnOrder',
  'refresh',
] as const;
// 1.7 导出按钮以组件和 ACL 动作标识，通常没有 x-action。
export const actionType = (n: Obj): string | undefined => {
  if (component(n) === 'ExportAttachmentAction') return 'export';
  if (n['x-action']) return n['x-action'];
  if (/^[A-Za-z0-9_]*OperationDispatchAction$/.test(component(n))) return 'operationDispatch';
  if (/^[A-Za-z0-9_]*DispatchReportAction$/.test(component(n))) return 'dispatchReport';
  return /^[A-Za-z0-9_]*ProcessDocumentsAction$/.test(component(n)) ? 'processDocuments' : undefined;
};
export function actionNodes(block: Obj) {
  const bar = kids(block).find((c) => component(c) === 'ActionBar');
  const table = kids(block).find((c) => component(c) === 'HighPerformanceTable');
  const row = table && kids(table).find((c) => c['x-action-column'] === 'actions');
  return [...(bar ? kids(bar) : []), ...(row ? kids(row).flatMap(kids) : [])].filter(actionType);
}
export function findAction(block: Obj, key: string) {
  ensure(Object.hasOwn(actions, key), '不支持的按钮类型');
  return one(
    actionNodes(block).filter((c) => actionType(c) === actions[key]),
    key + ' 按钮',
  );
}
export function formGrid(action: Obj) {
  const form = one(
    tableScope(action).filter((c) => deco(c) === 'FormBlockProvider'),
    '表单区块',
  );
  return child(child(form, 'FormV2'), 'Grid');
}
export function clean(n: Obj): Obj {
  // 1.7 的 patch 会把存储记录的时间戳附在当前节点上。字段配置中的同名属性依旧保留。
  const { properties, name, createdAt, updatedAt, 'x-index': index, ...value } = n;
  if (!value['x-async']) delete value['x-async'];
  if (entries(n).length) value.properties = Object.fromEntries(entries(n).map(([k, v]) => [k, clean(v)]));
  return value;
}
function canonical(n: Obj): any {
  const { properties, ...data } = n;
  return [data, entries(n).map(([k, v]) => [k, canonical(v)])];
}
export const revision = (schema: Obj) => sha(stable(canonical(clean(schema))));
export function pageId(p: Profile, s: string) {
  if (!s.includes('://')) return ident(s, '页面 UID');
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw Error('无效页面链接');
  }
  const prefix = p.url + '/admin/';
  ensure(
    !url.username && !url.password && (url.origin + url.pathname).startsWith(prefix),
    '页面链接与指定环境不一致',
  );
  const id = (url.origin + url.pathname).slice(prefix.length).replace(/\/$/, '');
  return ident(id, '页面路径，请提供 /admin/<UID> 或 UID');
}
export function guardModel(p: Profile, name: string) {
  ident(name, '表名');
  ensure(p.prefix && name.startsWith(p.prefix), '该表不在允许的 --prefix 范围');
}
export function guardParent(p: Profile, id: string) {
  ensure(p.root && String(id) === p.root, '父菜单不在允许的 --root 范围');
}
export async function loadPage(api: Api, s: string, write = false) {
  const id = pageId(api.target, s);
  const route = await api.route(id);
  if (write) guardParent(api.target, route.parentId);
  const schema = await api.schema(id);
  const all = walk(schema).map(uid);
  ensure(component(schema) === 'Page' && new Set(all).size === all.length, '页面存在缺失或重复 UID');
  return { schema, route, id };
}
export const summaryField = (f: Obj) => ({
  name: f.name,
  title: f.uiSchema?.title,
  interface: f.interface,
  type: f.type,
  required: required(f),
  unique: !!f.unique,
  primaryKey: !!f.primaryKey,
  ...(f.target && {
    target: f.target,
    foreignKey: f.foreignKey,
    sourceKey: f.sourceKey,
    targetKey: f.targetKey,
    through: f.through,
    otherKey: f.otherKey,
    labelField: f.uiSchema?.['x-component-props']?.fieldNames?.label,
  }),
  ...(f.patterns && { patterns: f.patterns }),
  ...(f.defaultValue !== undefined && { defaultValue: f.defaultValue }),
  options: f.uiSchema?.enum?.map((v: Obj) => ({ value: v.value, label: v.label })),
});
export const required = (f: Obj) => !!f.uiSchema?.required || f.allowNull === false;
export function field(model: Obj, key: string) {
  return one(
    model.fields.filter((f: Obj) => f.name === ident(key, '字段')),
    '字段 ' + key,
  );
}
export function brief({ id, title, schemaUid, parentId, type }: Obj) {
  return { id, title, schemaUid, parentId, type };
}
const describe = (n: Obj) => ({ uid: uid(n), type: deco(n) || component(n), collection: modelName(n) });
export function formLayouts(schema: Obj) {
  return walk(schema)
    .filter((n) => ['FormBlockProvider', 'DetailsBlockProvider'].includes(deco(n)))
    .map((n) => ({
      ...describe(n),
      settings: Object.fromEntries(
        Object.keys(defaultFormLayout).map((key) => [key, n['x-component-props']?.[key] ?? null]),
      ),
    }));
}
export function inspect(schema: Obj) {
  return {
    fingerprint: revision(schema),
    detailSubtables: walk(schema)
      .filter((n) => deco(n) === 'DetailsBlockProvider')
      .flatMap((provider) =>
        tableScope(provider)
          .filter(
            (n) =>
              component(n) === 'CollectionField' &&
              kids(n).some((c) =>
                ['AssociationField.SubTableV2', 'AssociationField.SubTable'].includes(component(c)),
              ),
          )
          .map((n) => ({
            provider: uid(provider),
            uid: uid(n),
            path: bindingPath(provider, n),
            mode: n['x-component-props']?.mode,
            showTitle: n['x-decorator-props']?.showTitle !== false,
          })),
      ),
    formLayouts: formLayouts(schema),
    tabs: kids(schema).map(describe),
    blocks: walk(schema)
      .filter((n) =>
        ['PerformanceTableProvider', 'FilterFormBlockProvider', 'FormBlockProvider'].includes(deco(n)),
      )
      .map(describe),
    tables: tables(schema).map((b) => {
      const table = child(b, 'HighPerformanceTable');
      const detailChildren = subTablePaths(table);
      return {
        ...describe(b),
        missingDefaults: tableDefaults.filter(
          (action) => !actionNodes(b).some((n) => actionType(n) === action),
        ),
        columns: columns(table).map((c) => ({
          field: columnName(c),
          ...(columnField(c)['x-component-props']?.fieldNames?.label
            ? { labelField: columnField(c)['x-component-props'].fieldNames.label }
            : {}),
          ...(columnField(c)['x-component-props']?.enableLink
            ? {
                details: ownBindings(columnField(c))
                  .slice(1)
                  .filter((n) => !detailChildren.has(n))
                  .map((n) => bindingPath(c, n)),
              }
            : {}),
          uid: uid(c),
          width: c['x-component-props']?.width,
          fixed: c['x-component-props']?.fixed,
        })),
        filters: filterBlocks(schema, b).map((n) => ({
          uid: uid(n),
          fields: bindings(n).map((x) => ({ field: bindingPath(n, x), operator: x['x-filter-operator'] })),
        })),
        actions: actionNodes(b).map((n) => {
          const props = n['x-component-props'],
            settings = n['x-action-settings'];
          return {
            uid: uid(n),
            type: actionType(n)!,
            title: n.title,
            form: ownBindings(n).map((x) => ({ field: fieldName(x), required: x.required })),
            fields: (
              props?.configColumns ||
              settings?.importSettings?.importColumns ||
              settings?.exportSettings
            )?.map((v: Obj) => v.dataIndex?.join('.')),
            unique: settings?.importSettings?.uniqueField,
            duplicate: settings?.importSettings?.duplicateStrategy,
          };
        }),
      };
    }),
  };
}
export class UnsupportedPath extends Error {}
// 1.7 useFilterActionProps 的字段树从第 1 层开始，在第 3 层只保留普通字段。
export const tableFilterDepth = 2;
export const depthReason = '1.7 表内筛选最多跨两层关联';
export function resolver(api: Api, model: Obj) {
  const cache = new Map<string, Obj>([[model.name, model]]);
  const lookup = (m: Obj, key: string) => {
    ident(key, '字段');
    if (!m.fields.some((v: Obj) => v.name === key)) throw new UnsupportedPath('字段不存在');
    return field(m, key);
  };
  return async (path: string, allowDetail = false) => {
    let m = model;
    const parts = path.split('.');
    if (parts.length > 5) throw new UnsupportedPath('列表字段最多跨四层关联');
    for (const name of parts.slice(0, -1)) {
      const f = lookup(m, name);
      // 允许通过单值关联访问所属单据的明细。整条路径只能进入一次一对多。
      const detail = allowDetail && f.type === 'hasMany';
      if (detail) allowDetail = false;
      if (!f.target || (!detail && !['belongsTo', 'hasOne'].includes(f.type)))
        throw new UnsupportedPath('需要单值关联 ' + name);
      if (!cache.has(f.target)) cache.set(f.target, await api.collection(f.target));
      m = cache.get(f.target)!;
    }
    const f = lookup(m, parts.at(-1)!);
    return { binding: m.name + '.' + f.name, field: f };
  };
}
// 子表字段的属性键通常只有末级名称，需要从其所属关联字段恢复完整路径。
function subTablePaths(root: Obj) {
  const paths = new Map<Obj, string>();
  function visit(n: Obj, key: string, owner?: string, nested = false) {
    if (nested && owner && n['x-collection-field']) {
      const path = key.includes('.') ? key : fieldName(n);
      paths.set(n, path.startsWith(owner + '.') ? path : owner + '.' + path);
    }
    const inside =
      nested || ['AssociationField.SubTableV2', 'AssociationField.SubTable'].includes(component(n));
    const prefix = n['x-collection-field']
      ? (paths.get(n) ?? (key.includes('.') ? key : fieldName(n)))
      : owner;
    for (const [childKey, c] of entries(n)) visit(c, childKey, prefix, inside);
  }
  visit(root, '');
  return paths;
}
// 同一次页面编译或核对内共享只读字段定义，不缓存业务数据、路由或页面配置。
export function pageReader(api: Api) {
  const models = new Map<string, Promise<Obj>>();
  let enabled: Promise<string[]> | undefined;
  const view: Api = Object.create(api);
  // 委托给原实例，避免在不具备 Api 私有方法的视图上执行请求。
  view.schema = (id: string) => api.schema(id);
  view.collection = (name: string) => {
    if (!models.has(name)) models.set(name, api.collection(name));
    return models.get(name)!;
  };
  view.plugins = (all = false) => (all ? api.plugins(true) : (enabled ??= api.plugins()));
  return view;
}
export async function verify(api: Api, schema: Obj) {
  api = pageReader(api);
  const errors: string[] = [];
  const bs = tables(schema);
  for (const f of walk(schema).filter((n) => deco(n) === 'FilterFormBlockProvider')) {
    const targets = f['x-filter-targets'] || [];
    if (
      !targets.length ||
      targets.some((x: Obj) => !bs.some((t) => uid(t) === x.uid && modelName(t) === modelName(f)))
    )
      errors.push('筛选目标缺失或绑定错误 ' + uid(f));
  }
  for (const b of bs) {
    const name = modelName(b),
      model = await api.collection(name);
    const filters = filterBlocks(schema, b);
    const resolve = resolver(api, model);
    const nested = subTablePaths(b);
    for (const zone of [b, ...filters]) {
      for (const n of ownBindings(zone)) {
        const path = nested.get(n) ?? bindingPath(zone, n);
        try {
          const { binding, field: f } = await resolve(path, nested.has(n));
          if (n['x-collection-field'] !== binding) errors.push('字段绑定错误 ' + path + ' ' + uid(n));
          const display = n['x-component-props']?.fieldNames?.label;
          if (f.type === 'hasMany' && typeof display === 'string' && display && !nested.has(n)) {
            const leaf = await resolve(path + '.' + display, true);
            if (leaf.field.target) errors.push('明细标题需要末级字段 ' + path);
          }
        } catch (e) {
          if (e instanceof Error && 'status' in e) throw e;
          errors.push('字段无效 ' + path + ' ' + uid(n));
        }
      }
    }
    const lists: { names: string[]; allowDetail?: boolean }[] = [
      // 同一明细关联可分列展示不同的末级字段。保留路径和显示字段的组合去重。
      {
        names: columns(child(b, 'HighPerformanceTable')).map((c) => {
          const path = columnName(c);
          const label = columnField(c)['x-component-props']?.fieldNames?.label;
          return label && model.fields.some((f: Obj) => f.name === path && f.type === 'hasMany')
            ? path + '.' + label
            : path;
        }),
        allowDetail: true,
      },
      ...filters.map((f) => ({ names: bindings(f).map((n) => bindingPath(f, n)) })),
    ];
    const observed = new Set<string>();
    for (const a of actionNodes(b)) {
      const kind = actionType(a)!;
      if (component(a) === 'ExportAttachmentAction' && typeof a.title === 'string' && a.title.includes('{{'))
        errors.push('导出按钮标题包含未解析的表达式，请用 action configure 设置纯文本标题 ' + uid(a));
      if (observed.has(kind) && Object.values(actions).includes(kind))
        errors.push('重复按钮 ' + kind + ' ' + uid(b));
      observed.add(kind);
      if (
        kind === 'filter' &&
        stable(a['x-component-props']?.configColumns || []) !==
          stable(b['x-component-props']?.configColumns || [])
      )
        errors.push('高级筛选两处配置不同 ' + uid(b));
      const settingsImport = a['x-action-settings']?.importSettings;
      if (kind === 'importXlsx' && settingsImport?.identifyDuplicates) {
        const unique = settingsImport.uniqueField;
        const names = settingsImport.importColumns?.map((c: Obj) => c.dataIndex?.join('.')) || [];
        if (!Array.isArray(unique) || !unique.length || !unique.every((k) => names.includes(k)))
          errors.push('导入查重字段无效 ' + uid(a));
      }
      const settings = a['x-action-settings'];
      const cols =
        a['x-component-props']?.configColumns ||
        settings?.importSettings?.importColumns ||
        settings?.exportSettings;
      if (cols) {
        const keys = cols.map((v: Obj) => v.dataIndex?.join('.'));
        lists.push({ names: keys, allowDetail: kind === 'filter' || kind === 'export' });
      }
      if (['create', 'update'].includes(a['x-action'])) {
        const form = formGrid(a);
        if (modelName(parent(schema, parent(schema, form))) !== name)
          errors.push('抽屉表单绑定错误 ' + uid(a));
        const fields = ownBindings(form).map((n) => nested.get(n) ?? bindingPath(form, n));
        lists.push({ names: fields, allowDetail: true });
        if (!walk(a).some((x) => x['x-action'] === 'submit')) errors.push('缺少提交按钮 ' + uid(a));
      }
    }
    for (const { names, allowDetail } of lists) {
      if (new Set(names).size !== names.length) errors.push('字段重复 ' + uid(b));
      for (const key of names)
        try {
          await resolve(key, allowDetail);
        } catch (e) {
          if (e instanceof Error && 'status' in e) throw e;
          errors.push('字段未定义 ' + key + ' ' + uid(b));
        }
    }
  }
  return { valid: !errors.length, errors, tableCount: bs.length, nodeCount: walk(schema).length };
}
