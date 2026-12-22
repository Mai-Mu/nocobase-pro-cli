import { compile, stableId } from './template.cjs';
import {
  type Missing,
  available,
  omit,
  optionalButton,
  placement,
  reportButtons,
  supported,
  useTitle,
} from './policy.js';
export { supported };
import { type Obj, ensure, csv, ident } from './config.js';
import {
  field,
  required,
  kids,
  walk,
  deco,
  bindings,
  fieldName,
  formGrid,
  columns,
  columnField,
  uid,
} from './tree.js';
import { attachDetails, viewAction } from './pages/details.js';
export { stableId };
export function label(value: any) {
  ensure(
    typeof value === 'string' && value.trim() && value.length <= 160 && !/[{}\r\n]/.test(value),
    '标题应为普通文本',
  );
  return value;
}
export function width(v: any) {
  const n = Number(v);
  ensure(Number.isInteger(n) && n >= 60 && n <= 800, '宽度应为 60 到 800 的整数');
  return n;
}
export function count(v: any) {
  const n = Number(v);
  ensure([1, 2, 3, 4].includes(n), '每行只支持 1 到 4 个字段');
  return n;
}
export function business(m: Obj) {
  return m.fields.filter((f: Obj) => supported(f) && useTitle(f)).map((f: Obj) => f.name) as string[];
}
export function meta(m: Obj, key: string) {
  const f = field(m, key);
  ensure(supported(f), '只支持普通文本、长文本、单选、整数和小数，无法配置 ' + key);
  return f;
}
export function op(f: Obj, operator?: string) {
  const text = ['input', 'textarea'].includes(f.interface);
  const value = (operator ?? (text ? 'includes' : 'eq')).replace(/^\$/, '');
  ensure(value === 'eq' || (value === 'includes' && text), '仅支持 eq 或文本 includes');
  return '$' + value;
}
export function item(m: Obj, name: string) {
  const f = meta(m, name);
  return { title: label(f.uiSchema?.title), dataIndex: [name] };
}
export const option = (m: Obj, k: string) => ({ ...item(m, k), isEnter: true, clearValueOnEnter: false });
export function duplicateHeaders(m: Obj, names: string[]) {
  return new Set(names.map((k) => field(m, k).uiSchema?.title)).size !== names.length;
}
export function missingRequired(m: Obj, names: string[]) {
  return m.fields
    .filter(
      (f: Obj) =>
        !f.primaryKey &&
        !f.autoIncrement &&
        !['createdAt', 'updatedAt', 'createdBy', 'updatedBy'].includes(f.interface) &&
        required(f) &&
        f.defaultValue == null &&
        !names.includes(f.name),
    )
    .map((f: Obj) => f.name) as string[];
}
export function coverage(m: Obj, names: string[], kind: string) {
  const needed = missingRequired(m, names);
  ensure(!needed.length, kind + ' 缺少必填字段 ' + needed.join(','));
}
export function excel(
  m: Obj,
  names: string[],
  incoming: boolean,
  unique?: string,
  duplicate = 'skip',
  widths: Obj = {},
) {
  ensure(names.length && new Set(names).size === names.length, 'Excel 字段为空或重复');
  const cols = names.map((k) => item(m, k));
  ensure(new Set(cols.map((v) => v.title)).size === cols.length, 'Excel 标题重复');
  if (!incoming)
    return {
      exportSettings: cols.map((v, i) => ({
        ...v,
        width: widths[names[i]] ? Math.ceil(widths[names[i]] / 7) : 20,
      })),
    };
  coverage(m, names, '导入');
  const keys = unique ? csv(unique) : [];
  ensure(
    keys.every((k) => names.includes(k)),
    '导入列必须包含查重字段',
  );
  ensure(['skip', 'overwrite'].includes(duplicate), '重复策略暂只支持 skip 或 overwrite');
  if (!keys.length) ensure(duplicate === 'skip', '覆盖需要指定查重字段');
  return {
    importSettings: {
      explain: '',
      importColumns: cols.map((v, i) => ({ ...v, required: required(field(m, names[i])) })),
      identifyDuplicates: !!keys.length,
      uniqueField: keys,
      duplicateStrategy: duplicate,
      triggerWorkflow: false,
    },
  };
}
export function layout(rows: Obj, n: number) {
  const list = Object.entries(rows);
  const result: Obj = {};
  for (let i = 0; i < list.length; i += n) {
    const [k, first] = list[i];
    result[k] = first;
    for (const [, row] of list.slice(i + 1, i + n)) Object.assign(first.properties, row.properties);
  }
  return result;
}
export function base(m: Obj, key: string) {
  const names = business(m);
  ensure(names.length, '没有可用业务字段');
  return {
    key,
    title: '页面',
    collection: m.name,
    columns: Object.fromEntries(names.map((k) => [k, 140])),
    filters: { [names[0]]: 'eq' },
    create: names,
    edit: names,
    import: names,
    export: names,
  };
}
export function generate(m: Obj, b: Obj, partial = false) {
  ensure(
    b &&
      typeof b === 'object' &&
      Object.keys(b).every((k) =>
        'key title collection columns filters create edit import export formColumns pageSize sort fixedLeft unique filterPlacement buttons'
          .split(' ')
          .includes(k),
      ),
    '蓝图包含未知属性',
  );
  ensure(
    b.collection === m.name &&
      m.fields.some((f: Obj) => f.name === 'id' && f.primaryKey) &&
      m.fields.filter((f: Obj) => f.primaryKey).length === 1,
    '仅支持主库单表 id 主键',
  );
  ensure(!m.filterTargetKey || [m.filterTargetKey].flat().join(',') === 'id', '只支持 id 定位记录');
  ensure(
    b.columns && b.filters && typeof b.filters === 'object' && !Array.isArray(b.filters),
    '需要 columns 与 filters',
  );
  const columns = Object.entries(b.columns).map(([key, w]) => {
    const f = meta(m, key);
    return { field: key, title: label(f.uiSchema?.title), width: width(w), required: required(f) };
  });
  const filters = Object.fromEntries(
    Object.entries(b.filters).map(([k, v]) => [k, op(meta(m, k), String(v))]),
  );
  if (!partial && b.create?.length) coverage(m, b.create, '新增');
  const kind = placement(b.filterPlacement);
  const fieldKeys = Object.keys(b.columns);
  const searchKeys = Object.keys(filters);
  const defaults = fieldKeys.slice(0, 1);
  const templateFields = (keys?: string[]) => (keys?.length ? keys : defaults);
  const { schema, route }: Obj = compile(
    {
      key: b.key,
      title: label(b.title),
      collection: m.name,
      dataSource: 'main',
      rowKey: 'id',
      pageSize: b.pageSize ?? 100,
      columns,
      filters: searchKeys.length ? filters : { [fieldKeys[0]]: '$eq' },
      create: templateFields(b.create),
      edit: templateFields(b.edit),
      import: templateFields(b.import),
      export: templateFields(b.export),
    },
    true,
  );
  const all = walk(schema),
    block = all.find((n) => deco(n) === 'PerformanceTableProvider')!,
    search = all.find((n) => deco(n) === 'FilterFormBlockProvider')!;
  const { actions, highperformancetable: table } = block.properties;
  const { filter, create, importFile, exportFile } = actions.properties;
  const rowActions = table.properties.rowActions,
    edit = rowActions.properties.space.properties.edit;
  const opts = (!partial && kind === 'advanced' && searchKeys.length ? searchKeys : fieldKeys).map((k) =>
    option(m, k),
  );
  filter['x-component-props'].configColumns = opts;
  Object.assign(block['x-component-props'], { heightMode: 'fullHeight', configColumns: opts });
  if (b.sort) {
    meta(m, b.sort);
    block['x-decorator-props'].params.sort = [b.sort];
  }
  if (b.fixedLeft) ensure(Object.hasOwn(b.columns, b.fixedLeft), '固定列未定义');
  for (const c of columns) {
    const col = table.properties['column_' + c.field];
    col.properties[c.field]['x-component-props'].ellipsis = true;
    if (b.fixedLeft === c.field) col['x-component-props'].fixed = 'left';
  }
  const searchActions = search.properties.filterForm.properties.actions.properties;
  searchActions.reset['x-component-props'] = { clearDefaultValue: true };
  searchActions.search.title = '查询';
  for (const n of bindings(search)) if (field(m, fieldName(n)).defaultValue != null) n.default = null;
  create.title = '新增';
  for (const popup of [create, edit]) {
    popup['x-component-props'].openSize = 'large';
    const grid = formGrid(popup);
    grid.properties = layout(grid.properties, count(b.formColumns ?? 2));
    if (popup === create)
      for (const n of bindings(grid)) {
        const f = field(m, fieldName(n));
        if (f.defaultValue !== undefined) n.default = f.defaultValue;
      }
    const submit = walk(popup).find((n) => n['x-action'] === 'submit')!;
    submit['x-action-settings'] = {};
  }
  const imp = importFile['x-action-settings'];
  imp.importMode = 'sync';
  if (!partial && b.import?.length) Object.assign(imp, excel(m, b.import, true, b.unique));
  const exp = exportFile['x-action-settings'];
  Object.assign(exp, {
    exportMode: 'sync',
    exportTitle: m.title,
    ...(b.export?.length && !partial ? excel(m, b.export, false, undefined, undefined, b.columns) : {}),
  });
  if (!partial) {
    if (kind !== 'form' || !searchKeys.length) delete kids(schema)[0].properties.filters;
    if (!b.create?.length) delete actions.properties.create;
    if (!b.edit?.length) delete table.properties.rowActions;
    if (!b.import?.length) delete actions.properties.importFile;
    if (!b.export?.length) delete actions.properties.exportFile;
  }
  return {
    route,
    schema,
    tab: kids(schema)[0],
    block,
    search,
    table,
    actions,
    rowActions,
    edit,
    create,
    filter,
    importFile,
    exportFile,
  };
}
// 只生成页面节点。缺少的业务字段和按钮收集到本次结果，绝不调用建表或改字段接口。
export function preparePage(m: Obj, input: Obj, plugins: string[]) {
  const missing: Missing[] = [];
  ensure(input.columns && typeof input.columns === 'object' && !Array.isArray(input.columns), '需要列表字段');
  const {
    titles = {},
    formRequired = [],
    editReadOnly = [],
    detailsLink,
    rowView = false,
    bulkDelete = false,
    ...rest
  } = input;
  ensure(titles && typeof titles === 'object' && !Array.isArray(titles), 'titles 应为字段标题映射');
  for (const [key, title] of Object.entries(titles)) {
    ident(key);
    label(title);
  }
  for (const keys of [formRequired, editReadOnly]) {
    ensure(Array.isArray(keys) && keys.length === new Set(keys).size, '表单字段配置无效或重复');
    for (const key of keys) ident(key);
  }
  ensure(
    typeof rowView === 'boolean' && typeof bulkDelete === 'boolean',
    'rowView 和 bulkDelete 必须为布尔值',
  );
  if (detailsLink !== undefined) ident(detailsLink);
  ensure(!rowView || detailsLink, '行查看按钮需要指定 detailsLink');
  // 仅调整页面编译所用的显示信息。可输入的序列编码仍由原字段组件处理。
  m = {
    ...m,
    fields: m.fields.map((f: Obj) => ({
      ...f,
      ...(f.interface === 'sequencev2' && f.inputable === true && f.uiSchema?.['x-component'] === 'Input'
        ? { interface: 'input' }
        : {}),
      ...(Object.hasOwn(titles, f.name) ? { uiSchema: { ...f.uiSchema, title: titles[f.name] } } : {}),
    })),
  };
  const b: Obj = { ...rest, columns: {}, filters: {} };
  const visible: string[] = [];
  for (const [key, w] of Object.entries(input.columns)) {
    if (!available(m, key, missing, '列表')) continue;
    b.columns[key] = width(w);
    visible.push(key);
  }
  const include = (key: string, where: string) => {
    if (!available(m, key, missing, where)) return false;
    // 表单、筛选、导入导出可以使用列表未展示的字段。生成后移除临时的列定义。
    b.columns[key] ??= 140;
    return true;
  };
  const standalone = placement(input.filterPlacement) === 'form';
  if (input.filters !== undefined)
    ensure(input.filters && typeof input.filters === 'object', 'filters 应为字段数组或字段与操作符的映射');
  if (Array.isArray(input.filters))
    ensure(
      input.filters.every((k: unknown) => typeof k === 'string') &&
        new Set(input.filters).size === input.filters.length,
      '筛选字段应为不重复的字段名',
    );
  const pairs = Array.isArray(input.filters)
    ? input.filters.map((k: string) => [k, undefined] as const)
    : Object.entries(input.filters ?? {});
  for (const [key, value] of pairs) {
    if (include(key, '筛选'))
      b.filters[key] = standalone ? op(field(m, key), value === undefined ? undefined : String(value)) : 'eq';
  }
  for (const key of ['create', 'edit', 'import', 'export']) {
    const names = input[key] ?? [];
    ensure(Array.isArray(names) && new Set(names).size === names.length, key + ' 字段列表无效或重复');
    b[key] = names.filter((k) => include(k, key));
    if (!names.length) continue;
    if (!optionalButton(missing, plugins, key, '整页')) {
      b[key] = [];
      continue;
    }
    if (!b[key].length) {
      omit(missing, 'button', '整页', key, '没有可配置的字段');
      continue;
    }
    if (['import', 'export'].includes(key) && duplicateHeaders(m, b[key])) {
      omit(missing, 'button', '整页', key, 'Excel 列标题重复');
      b[key] = [];
      continue;
    }
    if (key === 'import' && input.unique && csv(input.unique).some((k) => !b[key].includes(k))) {
      omit(missing, 'button', '整页', key, '缺少指定的导入查重字段，未降级到无查重导入');
      b[key] = [];
      continue;
    }
    if (key === 'create' || key === 'import') {
      const needed = missingRequired(m, b[key]);
      if (needed.length) {
        omit(missing, 'button', '整页', key, '缺少必填字段 ' + needed.join(','));
        b[key] = [];
      }
    }
  }
  for (const key of ['sort', 'fixedLeft'])
    if (b[key] && !visible.includes(b[key])) {
      omit(missing, 'setting', key, b[key], '目标列不可用');
      delete b[key];
    }
  if (!visible.length) {
    omit(missing, 'setting', '列表', input.collection, '没有可用的列表字段，未创建空页面');
    reportButtons(missing, b.buttons);
    return { missing };
  }
  const plan = generate(m, b);
  for (const key of Object.keys(b.columns))
    if (!visible.includes(key)) delete plan.table.properties['column_' + key];
  if (!Object.keys(b.filters).length || standalone) {
    const opts = (!standalone && pairs.length ? [] : visible).map((k) => option(m, k));
    plan.filter['x-component-props'].configColumns = opts;
    plan.block['x-component-props'].configColumns = opts;
  }
  for (const key of visible)
    if (Object.hasOwn(titles, key)) plan.table.properties['column_' + key].title = titles[key];
  for (const popup of [plan.create, plan.edit])
    for (const control of bindings(formGrid(popup))) {
      const key = fieldName(control);
      if (Object.hasOwn(titles, key)) control.title = titles[key];
      if (formRequired.includes(key)) control.required = true;
      if (popup === plan.edit && editReadOnly.includes(key)) control['x-disabled'] = true;
    }
  if (detailsLink) {
    if (!attachDetails(columns(plan.table), m, detailsLink, label(input.title + '详情'), 'drawer'))
      omit(missing, 'setting', '详情入口', detailsLink, '未找到对应列表列');
    else if (rowView) {
      const source = columnField(plan.table.properties['column_' + detailsLink]);
      const popup = structuredClone(source.properties.view);
      delete popup['x-action'];
      const row = plan.rowActions;
      row.title = '操作';
      row['x-component-props'].width = b.edit.length ? 160 : 104;
      const items = row.properties.space.properties;
      if (!b.edit.length) delete items.edit;
      else items.edit.title = '编辑';
      items.view = viewAction(
        stableId(uid(plan.block), 'row-view'),
        source['x-action-context'],
        '查看',
        popup,
      );
      plan.table.properties.rowActions = row;
    }
  }
  // 删除仅在蓝图明确启用时生成原生按钮，CLI 不调用业务记录删除接口。
  if (bulkDelete)
    plan.actions.properties.bulkDelete = {
      type: 'void',
      'x-uid': stableId(uid(plan.block), 'bulk-delete'),
      title: '删除',
      'x-align': 'right',
      'x-action': 'destroy',
      'x-component': 'Action',
      'x-use-component-props': 'useBulkDestroyActionProps',
      'x-component-props': {
        icon: 'DeleteOutlined',
        confirm: { title: '删除记录', content: '确定删除选中的记录吗？' },
      },
      'x-toolbar': 'ActionSchemaToolbar',
      'x-settings': 'actionSettings:bulkDelete',
      'x-decorator': 'ACLActionProvider',
      'x-acl-action': m.name + ':destroy',
      'x-acl-action-props': { skipScopeCheck: true },
      'x-action-settings': { triggerWorkflows: [] },
    };
  reportButtons(missing, b.buttons, plan.block);
  return { plan, missing };
}
export function blank(key: string, title: string) {
  ensure(/^[a-z][a-z0-9_-]{2,64}$/.test(key), '页面 key 格式不正确');
  const id = (name: string) => stableId(key, name);
  const route = {
    type: 'page',
    title: label(title),
    schemaUid: id('page'),
    menuSchemaUid: id('menu'),
    enableTabs: false,
    children: [{ type: 'tabs', schemaUid: id('tab'), tabSchemaName: id('tabName'), hidden: true }],
  };
  const schema = {
    'x-component': 'Page',
    'x-uid': route.schemaUid,
    type: 'void',
    properties: {
      [id('tabName')]: {
        'x-component': 'Grid',
        'x-uid': id('tab'),
        'x-async': true,
        'x-initializer': 'page:addBlock',
        type: 'void',
      },
    },
  };
  return { route, schema };
}
