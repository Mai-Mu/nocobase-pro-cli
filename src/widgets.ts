import { type Obj, type Opt, ident, csv, ensure, stable } from './config.js';
import { Api } from './http.js';
import { Draft } from './edit.js';
import { pageLog } from './pages/changelog.js';
import {
  one,
  parent,
  guardModel,
  bindings,
  byId,
  uid,
  component,
  deco,
  kids,
  walk,
  revision,
  child,
  modelName,
  fieldName,
  required,
  columns,
  columnName,
  columnField,
  field,
  keyOf,
  formGrid,
  findAction,
  actionNodes,
  actionType,
  actions,
  tableDefaults,
  tableScope,
  resolver,
  UnsupportedPath,
  tableFilterDepth,
  depthReason,
  filterBlocks,
} from './tree.js';
import {
  stableId,
  generate,
  base,
  meta,
  op,
  option,
  excel,
  label,
  width,
  count,
  missingRequired,
  business,
  duplicateHeaders,
} from './factory.js';
import { requirePlugins } from './create.js';
import { available, omit, optionalButton, placement } from './policy.js';
import { compile, defaultFormLayout } from './template.cjs';

function next(p: Obj, n: Obj) {
  return kids(p)[kids(p).indexOf(n) + 1];
}
function reorder<T>(items: T[], key: (x: T) => string, name: string, o: Opt) {
  if (!o.after && !o.before) return items;
  ensure(!(o.after && o.before), 'before 和 after 只能选一个');
  const target = o.after || o.before;
  ensure(target !== name, '不能相对自己排序');
  const moving = items.find((x) => key(x) === name);
  ensure(moving, '未找到移动项');
  const result = items.filter((x) => x !== moving);
  const i = result.findIndex((x) => key(x) === target);
  ensure(i >= 0, '找不到参照项 ' + target);
  result.splice(i + (o.after ? 1 : 0), 0, moving);
  return result;
}
function patchProps(d: Draft, node: Obj, props: Obj) {
  d.patch(node, { 'x-component-props': { ...node['x-component-props'], ...props } });
}
function rowOf(root: Obj, n: Obj) {
  const col = parent(root, n),
    row = parent(root, col);
  ensure(
    component(col) === 'Grid.Col' && component(row) === 'Grid.Row' && kids(col).length === 1,
    '不支持嵌套或混合布局',
  );
  return { col, row };
}
async function advanced(api: Api, d: Draft, cmd: string, o: Opt, b: Obj, m: Obj) {
  if (o.operator) {
    omit(d.missing, 'setting', '表内筛选', o.field, '操作符由使用者查询时选择');
    if (cmd === 'filter configure' && !o.before && !o.after) return;
  }
  const a = findAction(b, 'filter');
  const items: Obj[] = a['x-component-props']?.configColumns || [];
  const name = (v: Obj) => v.dataIndex.join('.');
  ensure(
    stable(items) === stable(b['x-component-props']?.configColumns || []),
    '高级筛选两处配置不一致，请先核对',
  );
  const old = items.some((v) => name(v) === o.field);
  let result = items;
  if (cmd === 'filter add' && !old) {
    try {
      if (o.field.split('.').length > tableFilterDepth + 1) throw new UnsupportedPath(depthReason);
      const { field } = await resolver(api, m)(o.field, true);
      if (field.target || field.uiSchema?.['x-display'] === 'hidden') {
        omit(d.missing, 'field', '筛选', o.field, '需要可见的末级字段');
        return;
      }
      result = [
        ...items,
        {
          title: field.uiSchema?.title || field.name,
          dataIndex: o.field.split('.'),
          isEnter: true,
          clearValueOnEnter: false,
        },
      ];
    } catch (e) {
      if (!(e instanceof UnsupportedPath)) throw e;
      omit(d.missing, 'field', '筛选', o.field, e.message);
      return;
    }
  }
  if (cmd === 'filter configure') {
    if (!old) {
      omit(d.missing, 'field', cmd, o.field, '尚未配置该筛选项');
      return;
    }
    ensure(o.before || o.after, '需要指定排序参照');
    result = reorder(items, name, o.field, o);
  }
  if (cmd === 'filter remove') {
    if (!old) return;
    result = items.filter((v) => name(v) !== o.field);
  }
  ensure(result.length, '高级筛选至少保留一个字段');
  for (const n of [a, b]) patchProps(d, n, { configColumns: result });
}
function filters(d: Draft, cmd: string, o: Opt, b: Obj, m: Obj, t: Obj) {
  const f = meta(m, o.field);
  const search = one(filterBlocks(d.root, b), '绑定当前表格的查询区');
  ensure(modelName(search) === m.name && search['x-filter-targets'].length === 1, '查询区不属于单一目标');
  const grid = child(child(search, 'FormV2'), 'Grid');
  const list = bindings(grid);
  const matches = list.filter((c) => fieldName(c) === o.field);
  ensure(matches.length <= 1, '筛选字段有重复');
  const n = matches[0];
  if (cmd === 'filter add') {
    const operator = op(f, o.operator);
    if (n) {
      ensure(!o.operator || n['x-filter-operator'] === operator, '已有不同操作符，请用 filter configure');
      return;
    }
    const original = child(child(t.search, 'FormV2'), 'Grid').properties.conditions;
    const col = original.properties['col_' + o.field];
    const fresh = bindings(col)[0];
    fresh['x-filter-operator'] = operator;
    const last = kids(grid).at(-1);
    if (last && component(last) === 'Grid.Row' && kids(last).length < 4)
      d.insert(last, 'col_' + o.field, col);
    else d.insert(grid, 'row_' + o.field, { ...original, properties: { ['col_' + o.field]: col } });
    return;
  }
  if (cmd === 'filter remove') {
    if (!n) return;
    const { row, col } = rowOf(d.root, n);
    d.remove(kids(row).length === 1 ? row : col);
    return;
  }
  if (!n) {
    omit(d.missing, 'field', cmd, o.field, '常驻筛选不存在');
    return;
  }
  ensure(o.operator || o.after || o.before, '需要指定操作符或排序');
  if (o.operator) d.patch(n, { 'x-filter-operator': op(f, o.operator) });
  if (o.before || o.after) {
    const target = one(
      list.filter((x) => fieldName(x) === (o.before || o.after)),
      '参照字段',
    );
    const { col, row } = rowOf(d.root, n),
      ref = rowOf(d.root, target);
    ensure(!(o.before && o.after) && n !== target, '请指定一个不同的参照字段');
    ensure(row === ref.row || kids(ref.row).length < 4, '目标行已有四个筛选项');
    d.move(col, ref.row, o.before ? ref.col : next(ref.row, ref.col));
    if (!kids(row).length) d.remove(row);
  }
}
function forms(d: Draft, cmd: string, o: Opt, b: Obj, m: Obj, t: Obj) {
  ensure(['create', 'edit'].includes(o.form), 'form 应为 create 或 edit');
  const action = findAction(b, o.form),
    grid = formGrid(action);
  ensure(modelName(parent(d.root, parent(d.root, grid))) === m.name, '表单绑定不一致');
  const fields = bindings(grid);
  if (cmd === 'form fields add') {
    const from = formGrid(t[o.form]);
    for (const name of csv(o.fields)) {
      meta(m, name);
      if (fields.some((n) => fieldName(n) === name)) continue;
      const original = one(
        bindings(from).filter((n) => fieldName(n) === name),
        '模板字段',
      );
      const { col, row } = rowOf(from, original);
      const id = stableId(uid(grid), 'row:' + name);
      d.insert(grid, 'row_extra_' + name, { ...row, 'x-uid': id, properties: { ['col_' + name]: col } });
    }
    return;
  }
  if (cmd === 'form validation') {
    const f = meta(m, o.field);
    const matching = fields.filter((v) => fieldName(v) === o.field);
    if (!matching.length) {
      omit(d.missing, 'field', cmd, o.field, '未放入目标表单');
      return;
    }
    const n = one(matching, '表单字段');
    ensure(['true', 'false'].includes(o.required), 'required 需要 true 或 false');
    ensure(o.required === 'true' || !required(f), '不能在表单中取消数据表要求的必填');
    d.patch(n, { required: o.required === 'true' });
    return;
  }
  if (o.standard) {
    const provider = parent(d.root, parent(d.root, grid));
    patchProps(d, provider, defaultFormLayout);
    if (!o.columns) return;
  }
  const per = count(o.columns);
  const rows = kids(grid);
  ensure(
    rows.every(
      (r) =>
        component(r) === 'Grid.Row' &&
        kids(r).every(
          (c) => component(c) === 'Grid.Col' && kids(c).length === 1 && kids(c)[0]['x-collection-field'],
        ),
    ),
    '仅支持单字段列的普通表单',
  );
  const cols = rows.flatMap(kids);
  const groups = Math.ceil(cols.length / per);
  while (rows.length < groups) {
    const name = 'layout_' + rows.length;
    rows.push(
      d.insert(grid, name, { type: 'void', 'x-uid': stableId(uid(grid), name), 'x-component': 'Grid.Row' }),
    );
  }
  for (let i = 0; i < groups; i++) {
    const row = rows[i];
    const expected = cols.slice(i * per, i * per + per);
    for (let j = 0; j < expected.length; j++)
      if (kids(row)[j] !== expected[j]) d.move(expected[j], row, kids(row)[j]);
  }
  for (const row of rows.slice(groups)) {
    ensure(!kids(row).length, '有非表单内容，无法自动重排');
    d.remove(row);
  }
}
// 只针对当前表格的本表字段，不进入关联详情、子表、表单或嵌套列表。
function directDetails(table: Obj, m: Obj, name: string) {
  const results: Obj[] = [];
  for (const provider of tableScope(table).filter((n) => deco(n) === 'DetailsBlockProvider')) {
    const p = provider['x-decorator-props'];
    if (
      modelName(provider) !== m.name ||
      p.dataSource !== 'main' ||
      p.action !== 'get' ||
      !p.readPretty ||
      p.association ||
      p.resource ||
      p.params
    )
      continue;
    const view = child(provider, 'Details');
    for (const item of bindings(view)) {
      if (
        item['x-collection-field'] !== m.name + '.' + name ||
        deco(item) !== 'FormItem' ||
        !item['x-read-pretty']
      )
        continue;
      let cur = parent(view, item);
      if (keyOf(cur, item) !== name) continue;
      while (cur !== view && ['Grid.Col', 'Grid.Row', 'Grid'].includes(component(cur)))
        cur = parent(view, cur);
      if (cur === view) results.push(item);
    }
  }
  return results;
}
export function ungroupInteger(table: Obj, m: Obj, name: string, apply: (n: Obj, props: Obj) => void) {
  const control = columnField(
    one(
      columns(table).filter((c) => columnName(c) === name),
      '目标整数列',
    ),
  );
  const f = field(m, name);
  ensure(
    f.interface === 'integer' &&
      f.type === 'integer' &&
      !f.target &&
      control['x-collection-field'] === m.name + '.' + name &&
      control['x-read-pretty'] === true,
    '去除千位分隔符需要本表只读整数列',
  );
  for (const item of [control, ...directDetails(table, m, name)]) apply(item, { separator: '0.00' });
}
function tableColumns(d: Draft, cmd: string, o: Opt, b: Obj, m: Obj, t: Obj) {
  const table = child(b, 'HighPerformanceTable'),
    list = columns(table);
  if (cmd === 'table columns add') {
    const buttons = kids(table).find((n) => n['x-action-column']);
    for (const name of csv(o.fields)) {
      meta(m, name);
      if (list.some((c) => columnName(c) === name)) continue;
      const key = 'column_' + name;
      d.insert(table, key, t.table.properties[key], buttons);
    }
    // 首次给空表格拉列时填充表内筛选。已选过筛选字段的表格保持原选择。
    if (!list.length && actionNodes(b).some((n) => actionType(n) === 'filter')) {
      const a = findAction(b, 'filter');
      if (![a, b].some((n) => n['x-component-props']?.configColumns?.length)) {
        const configColumns = csv(o.fields).map((k) => option(m, k));
        for (const node of [a, b]) patchProps(d, node, { configColumns });
      }
    }
    return;
  }
  const matching = list.filter((c) => columnName(c) === o.field);
  if (!matching.length) {
    omit(d.missing, 'field', cmd, o.field, '未放入目标表格');
    return;
  }
  const node = one(matching, '目标列');
  const props: Obj = {};
  ensure(
    o.width || o.fixed || o.before || o.after || o['show-time'] || o['no-grouping'],
    '请指定列宽、固定方式、排序或显示格式',
  );
  if (o['no-grouping']) ungroupInteger(table, m, o.field, (n, props) => patchProps(d, n, props));
  if (o['show-time']) {
    const f = field(m, o.field);
    const binding = m.name + '.' + f.name;
    const control = columnField(node);
    ensure(
      ['createdAt', 'updatedAt', 'datetime', 'datetimeNoTz'].includes(f.interface) &&
        control['x-collection-field'] === binding,
      '显示时间需要本表日期时间字段',
    );
    const format = { showTime: true, dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss' };
    patchProps(d, control, {
      dataPickerFormat: { ...control['x-component-props']?.dataPickerFormat, picker: 'date', ...format },
    });
    for (const item of directDetails(table, m, f.name)) patchProps(d, item, format);
  }
  if (o.width) props.width = width(o.width);
  if (o.fixed) {
    ensure(['left', 'right', 'none'].includes(o.fixed), '固定方式为 left、right 或 none');
    props.fixed = o.fixed === 'none' ? false : o.fixed;
  }
  if (Object.keys(props).length) patchProps(d, node, props);
  if (o.before || o.after) {
    const seq = reorder(list, columnName, o.field, o);
    const target = seq[seq.indexOf(node) + 1] || kids(table).find((n) => n['x-action-column']);
    d.move(node, table, target);
  }
}
function buttons(d: Draft, cmd: string, o: Opt, b: Obj, m: Obj, t: Obj) {
  const kind = o.action ?? cmd.split(' ')[0];
  ensure(Object.hasOwn(actions, kind), '按钮类型未适配');
  if (cmd === 'action add') {
    const present = actionNodes(b).filter((n) => actionType(n) === actions[kind]);
    if (present.length) {
      const n = one(present, '已有按钮');
      if (o.fields) {
        const items =
          n['x-component-props']?.configColumns ||
          n['x-action-settings']?.importSettings?.importColumns ||
          n['x-action-settings']?.exportSettings;
        const names = items ? items.map((v: Obj) => v.dataIndex.join('.')) : bindings(n).map(fieldName);
        ensure(stable(names) === stable(csv(o.fields)), '按钮已存在且字段不同，请用增量配置命令');
      }
      return;
    }
    if (kind === 'edit') {
      const table = child(b, 'HighPerformanceTable');
      const row = kids(table).find((n) => n['x-action-column'] === 'actions');
      if (row) d.insert(child(row, 'Space'), 'edit', t.edit);
      else d.insert(table, 'rowActions', t.rowActions);
      return;
    }
    if (kind === 'filter' && o.fields)
      t.filter['x-component-props'].configColumns = csv(o.fields).map((k) => option(m, k));
    if (kind === 'filter') patchProps(d, b, { configColumns: t.filter['x-component-props'].configColumns });
    const key = kind === 'import' || kind === 'export' ? kind + 'File' : kind;
    d.insert(child(b, 'ActionBar'), key, t[key]);
    return;
  }
  const n = findAction(b, kind);
  if (cmd === 'action configure') {
    ensure(o.title || o.size, '请指定标题或抽屉尺寸');
    if (o.title) d.patch(n, { title: label(o.title) });
    if (o.size) {
      ensure(
        ['edit', 'create'].includes(kind) && ['small', 'middle', 'large'].includes(o.size),
        '只支持表单抽屉 small、middle、large',
      );
      patchProps(d, n, { openSize: o.size });
    }
    return;
  }
  const prior = n['x-action-settings'] || {};
  const fields = csv(o.fields);
  if (kind === 'import') {
    const prev = prior.importSettings || {};
    const unique = o.unique ?? (prev.identifyDuplicates ? prev.uniqueField?.join(',') : undefined);
    if (unique && csv(unique).some((k) => !fields.includes(k))) {
      omit(d.missing, 'button', cmd, kind, '导入查重字段缺失，已保留原配置');
      return;
    }
    const { importSettings } = excel(m, fields, true, unique, o.duplicate ?? prev.duplicateStrategy);
    const { explain, triggerWorkflow, ...settings } = importSettings!;
    d.patch(n, { 'x-action-settings': { ...prior, importSettings: { ...prev, ...settings } } });
  } else {
    const { exportSettings } = excel(m, fields, false);
    const cols = exportSettings!.map(
      (v: Obj) => prior.exportSettings?.find((x: Obj) => stable(x.dataIndex) === stable(v.dataIndex)) ?? v,
    );
    d.patch(n, {
      'x-action-settings': {
        ...prior,
        exportSettings: cols,
        ...(o.title ? { exportTitle: label(o.title) } : {}),
      },
    });
  }
}
// 空表格仅保留容器和五项默认操作，无须依赖业务字段或 Excel 插件。
export function emptyBlock(key: string, name: string, withExport = false) {
  const keys = ['seed'];
  const template: Obj = compile(
    {
      key,
      title: '区块',
      collection: name,
      rowKey: 'id',
      dataSource: 'main',
      pageSize: 100,
      columns: [{ field: 'seed', title: '模板', width: 140 }],
      filters: { seed: '$eq' },
      create: keys,
      edit: keys,
      import: keys,
      export: keys,
    },
    true,
  );
  const tab = kids(template.schema)[0];
  const block = kids(kids(tab.properties.list)[0])[0];
  const table = child(block, 'HighPerformanceTable'),
    actions = child(block, 'ActionBar');
  const actionColumn = table.properties.rowActions;
  const createAction = actions.properties.create;
  const editAction = child(actionColumn, 'Space').properties.edit;
  child(actionColumn, 'Space').properties = {};
  table.properties = {};
  actions.properties = Object.fromEntries(
    Object.entries<Obj>(actions.properties).filter(
      ([, node]) =>
        tableDefaults.some((k) => k === actionType(node)) || (withExport && actionType(node) === 'export'),
    ),
  );
  actions.properties.filter['x-component-props'].configColumns = [];
  if (withExport) actions.properties.exportFile['x-action-settings'].exportSettings = [];
  block['x-component-props'].configColumns = [];
  return {
    tab,
    block,
    search: kids(kids(tab.properties.filters)[0])[0],
    table,
    actions,
    actionColumn,
    createAction,
    editAction,
  };
}
// 删除前验证完整选择和外部筛选绑定。只清理本次删除后变空的列或行。
function removeBlocks(api: Api, d: Draft, o: Opt) {
  const ids = o.block.split(',').map((k) => ident(k.trim(), '区块 UID'));
  ensure(new Set(ids).size === ids.length, '区块 UID 重复');
  const before = revision(d.root);
  const targets = ids.map((id) => {
    const block = byId(d.root, id),
      type = deco(block);
    ensure(
      ['FilterFormBlockProvider', 'PerformanceTableProvider'].includes(type),
      '仅支持删除独立查询区和高性能表格',
    );
    const collection = modelName(block);
    guardModel(api.target, collection);
    ensure((block['x-decorator-props']?.dataSource ?? 'main') === 'main', '只支持主库');
    const { col, row } = rowOf(d.root, block),
      tab = parent(d.root, row);
    ensure(component(tab) === 'Grid' && kids(d.root).includes(tab), '仅支持直接位于页签中的区块');
    return { id, type, collection, col, row, tab };
  });
  const selected = new Set(targets.map((t) => t.col));
  const layouts = new Set<Obj>();
  // 先移除筛选区再移除目标表格。多列共行时保留未选中的兄弟列。
  targets.sort(
    (a, b) => Number(a.type === 'PerformanceTableProvider') - Number(b.type === 'PerformanceTableProvider'),
  );
  for (const t of targets) {
    const layout = kids(t.row).every((c) => selected.has(c)) ? t.row : t.col;
    layouts.add(layout);
    d.models.add(t.collection);
    d.removedBlocks.push({
      uid: t.id,
      type: t.type,
      collection: t.collection,
      tab: uid(t.tab),
      layoutUid: uid(layout),
    });
  }
  const gone = new Set([...layouts].flatMap(walk).map(uid));
  for (const n of walk(d.root)) {
    if (gone.has(uid(n))) continue;
    const ref = n['x-filter-targets']?.find((t: Obj) => gone.has(t.uid));
    ensure(!ref, '区块 ' + uid(n) + ' 仍绑定目标表格，请核对删除范围，未自动删除关联区块');
  }
  for (const layout of layouts) d.remove(layout);
  const check = new Draft(d.root);
  for (const op of d.undo) check.replay(op);
  ensure(revision(check.root) === before, '无法完整还原区块，取消删除');
}
export async function modify(api: Api, d: Draft, cmd: string, o: Opt) {
  if (cmd === 'block remove') return removeBlocks(api, d, o);
  const add = cmd === 'block add',
    newTable = add && o.type === 'table';
  if (add) ensure(newTable || o.type === 'filter', '区块支持 table 和 filter');
  const b = newTable ? null : byId(d.root, ident(o.block, '区块 UID'));
  const name = newTable ? ident(o.collection, '表名') : modelName(b!);
  guardModel(api.target, name);
  d.models.add(name);
  if (b)
    ensure(
      b['x-decorator-props']?.dataSource === 'main' || !b['x-decorator-props']?.dataSource,
      '只支持主库',
    );
  if (cmd === 'block layout') {
    ensure(!!o.before !== !!o.after, '指定一个 before 或 after 区块 UID');
    const ref = byId(d.root, o.before || o.after);
    ensure(
      ['PerformanceTableProvider', 'FilterFormBlockProvider'].includes(deco(b!)) &&
        ['PerformanceTableProvider', 'FilterFormBlockProvider'].includes(deco(ref)) &&
        modelName(ref) === name,
      '只支持移动同表的表格与筛选区块',
    );
    const { row } = rowOf(d.root, b!),
      target = rowOf(d.root, ref).row;
    const grid = parent(d.root, row);
    ensure(
      kids(row).length === 1 &&
        kids(target).length === 1 &&
        grid === parent(d.root, target) &&
        row !== target,
      '需要同页签独立行',
    );
    d.move(row, grid, o.before ? target : next(grid, target));
    return;
  }
  if (b) ensure(deco(b) === 'PerformanceTableProvider', '目标不是高性能表格区块');
  const plugins = await requirePlugins(api, ['high-performance-table']);
  const m = await api.collection(name);
  const key = 'w-' + stableId(uid(d.root), [name, o.key, o.block, o.tab].join('|'));
  if (add) {
    const t = emptyBlock(key, name);
    if (newTable) {
      ensure(!o.block, '放表格时无需指定 --block');
      if (o.key) ident(o.key);
      const grid = one(
        kids(d.root).filter((c) => component(c) === 'Grid' && (!o.tab || uid(c) === o.tab)),
        '页面 Grid',
      );
      const existing = kids(grid).find((row) => uid(row) === uid(t.tab.properties.list));
      if (existing) {
        ensure(modelName(byId(existing, uid(t.block))) === name, '区块冲突');
        return;
      }
      const log = pageLog(d.root);
      d.insert(grid, 'list_' + uid(t.block), t.tab.properties.list, log?.grid === grid ? log.row : undefined);
      return;
    }
    ensure(!o.collection && !o.tab && !o.key, '查询区自动使用目标表格的表和页签');
    if (filterBlocks(d.root, b!).length) return;
    const { row } = rowOf(d.root, b!);
    const grid = parent(d.root, row);
    t.search['x-filter-targets'] = [{ uid: uid(b!) }];
    t.search.properties.filterForm.properties.grid.properties = {};
    d.insert(grid, 'filters_' + uid(b!), t.tab.properties.filters, row);
    return;
  }
  const kind = o.action ?? o.form ?? cmd.split(' ')[0];
  const has = (value: string) => actionNodes(b!).some((n) => actionType(n) === actions[value]);
  if (cmd.startsWith('filter ') && placement(o.placement) === 'advanced') {
    if (!has('filter')) {
      omit(d.missing, 'button', cmd, 'filter', '未找到表格筛选按钮');
      return;
    }
    return advanced(api, d, cmd, o, b!, m);
  }
  if (
    cmd.startsWith('action ') ||
    cmd.startsWith('form ') ||
    ['import configure', 'export configure'].includes(cmd)
  ) {
    if (!Object.hasOwn(actions, kind)) {
      omit(d.missing, 'button', cmd, kind, '没有已适配的按钮实现');
      return;
    }
    if (!optionalButton(d.missing, plugins, kind, cmd)) return;
    if (cmd !== 'action add' && !has(kind)) {
      omit(d.missing, 'button', cmd, kind, '未配置该按钮');
      return;
    }
    if (cmd === 'action add' && tableDefaults.some((x) => x === kind) && kind !== 'filter') {
      if (has(kind)) return;
      if (kind === 'formulaBlock' && !has('filter')) {
        omit(d.missing, 'button', cmd, kind, '方案筛选依赖表格筛选');
        return;
      }
      const source = emptyBlock(key, name).actions.properties[kind];
      d.insert(child(b!, 'ActionBar'), kind, source);
      return;
    }
  }
  if (o.fields) {
    const names = csv(o.fields).filter((k) => available(m, k, d.missing, cmd));
    if (!names.length) {
      if (cmd === 'action add' || ['import configure', 'export configure'].includes(cmd))
        omit(d.missing, 'button', cmd, kind, '没有可配置的字段');
      return;
    }
    o = { ...o, fields: names.join(',') };
  }
  if (
    cmd === 'import configure' ||
    (cmd === 'action add' && ['create', 'import'].includes(kind) && !has(kind))
  ) {
    const needed = missingRequired(m, o.fields ? csv(o.fields) : business(m));
    if (needed.length) {
      omit(d.missing, 'button', cmd, kind, '缺少必填字段 ' + needed.join(','));
      return;
    }
  }
  if (o.field && cmd !== 'table columns update' && !available(m, o.field, d.missing, cmd)) return;
  if (cmd.startsWith('filter ') && !filterBlocks(d.root, b!).length) {
    omit(d.missing, 'setting', cmd, o.field, '未配置独立查询区');
    return;
  }
  if (cmd === 'action add' && !has(kind) && !business(m).length) {
    omit(d.missing, 'button', cmd, kind, '没有可配置的字段');
    return;
  }
  if (
    ['import', 'export'].includes(kind) &&
    cmd !== 'action configure' &&
    duplicateHeaders(m, o.fields ? csv(o.fields) : business(m))
  ) {
    omit(d.missing, 'button', cmd, kind, 'Excel 列标题重复');
    return;
  }
  const def: Obj = base(m, key);
  def.filters = Object.fromEntries(def.create.map((k: string) => [k, 'eq']));
  if (cmd === 'action add' && o.fields && ['create', 'edit', 'import', 'export'].includes(o.action)) {
    def[o.action] = csv(o.fields);
  }
  const t = generate(m, def, true);
  if (cmd.startsWith('filter ')) return filters(d, cmd, o, b!, m, t);
  if (cmd.startsWith('form ')) return forms(d, cmd, o, b!, m, t);
  if (cmd.startsWith('table ')) return tableColumns(d, cmd, o, b!, m, t);
  return buttons(d, cmd, o, b!, m, t);
}
