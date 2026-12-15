import { type Obj, type Opt, ensure, stable, ident } from './config.js';
import { Api } from './http.js';
import { Draft } from './edit.js';
import { compile, stableId } from './template.cjs';
import { width, label, count } from './factory.js';
import { omit, optionalButton, placement, reportButtons } from './policy.js';
import {
  UnsupportedPath,
  actionNodes,
  actionType,
  guardModel,
  modelName,
  byId,
  uid,
  deco,
  component,
  columns,
  columnName,
  child,
  findAction,
  one,
  resolver,
  bindings,
  filterBlocks,
  parent,
  kids,
  revision,
} from './tree.js';
import { requirePlugins } from './create.js';

function fields(specs: Obj[], allowed: string[]) {
  ensure(Array.isArray(specs) && specs.length > 0, '字段清单不能为空');
  for (const item of specs) {
    ensure(
      Object.keys(item).every((k) => allowed.includes(k)),
      '字段清单包含未知选项',
    );
    label(item.title);
    ensure(typeof item.path === 'string', '字段缺少路径');
    for (const part of item.path.split('.')) ident(part, '字段路径');
  }
  ensure(new Set(specs.map((x) => x.path)).size === specs.length, '字段路径重复');
}
function operator(field: Obj) {
  if (['input', 'textarea', 'sequencev2', 'sequence'].includes(field.interface)) return '$includes';
  if (['date', 'datetimeNoTz', 'datetime'].includes(field.interface)) return '$dateOn';
  ensure(
    ['m2o', 'integer', 'select', 'decimal'].includes(field.interface),
    '查询字段类型未适配 ' + field.name,
  );
  return '$eq';
}
// 对已存在的列表补齐缺列。只处理指定的表格和查询区，不重建页面、路由或数据表。
export async function configureTable(api: Api, d: Draft, o: Opt, plan: Obj) {
  ensure(
    plan &&
      Object.keys(plan).every((k) =>
        [
          'collection',
          'columns',
          'filters',
          'perRow',
          'advanced',
          'exportTitle',
          'filterPlacement',
          'buttons',
        ].includes(k),
      ),
    '未知的列表蓝图配置',
  );
  const b = byId(d.root, o.block),
    name = modelName(b);
  ensure(
    deco(b) === 'PerformanceTableProvider' &&
      name === plan.collection &&
      b['x-decorator-props'].dataSource === 'main',
    '高性能表格或主库绑定不符',
  );
  guardModel(api.target, name);
  d.models.add(name);
  const table = child(b, 'HighPerformanceTable');
  const perRow = count(plan.perRow ?? 4);
  fields(plan.columns, ['path', 'title', 'width']);
  if (plan.filters !== undefined) {
    ensure(Array.isArray(plan.filters), 'filters 应为数组');
    if (plan.filters.length) fields(plan.filters, ['path', 'title', 'placeholder', 'labelField']);
  }
  ensure(plan.advanced === undefined || typeof plan.advanced === 'boolean', 'advanced 必须是布尔值');
  if (plan.exportTitle !== undefined) label(plan.exportTitle);
  const plugins = await requirePlugins(api, ['high-performance-table']);
  const m = await api.collection(name),
    resolve = resolver(api, m);
  const standalone = placement(plan.filterPlacement) === 'form';
  reportButtons(d.missing, plan.buttons, b);
  const has = (kind: string) => actionNodes(b).some((n) => actionType(n) === kind);
  const select = async (items: Obj[], section: string) => {
    const result: Obj[] = [];
    for (const item of items) {
      let path = item.path;
      try {
        const { field: f } = await resolve(path);
        if (section === '列表' && f.target) throw new UnsupportedPath('请选择关联表末级字段');
        if (section === '筛选') {
          if (f.interface === 'm2o') {
            const child = path + '.' + ident(item.labelField || 'name');
            await resolve(child);
            if (!standalone) path = child;
          } else if (f.target) throw new UnsupportedPath('不支持的关联筛选类型');
          else if (!standalone && f.uiSchema?.['x-display'] === 'hidden') {
            const fk = m.fields.find(
              (k: Obj) =>
                k.type === 'belongsTo' &&
                k.foreignKey === path &&
                plan.columns.some((c: Obj) => c.path === k.name + '.' + k.targetKey),
            );
            if (!fk) throw new UnsupportedPath('隐藏字段没有对应的已展示关联编码');
            path = fk.name + '.' + fk.targetKey;
            await resolve(path);
          }
          if (
            standalone &&
            ![
              'input',
              'textarea',
              'sequencev2',
              'sequence',
              'date',
              'datetimeNoTz',
              'datetime',
              'm2o',
              'integer',
              'select',
              'decimal',
            ].includes(f.interface)
          )
            throw new UnsupportedPath('未适配的独立查询控件');
        }
        if (!result.some((s) => s.path === path)) result.push({ ...item, path });
      } catch (e) {
        if (!(e instanceof UnsupportedPath)) throw e;
        omit(d.missing, 'field', section, item.path, e.message);
      }
    }
    return result;
  };
  plan = { ...plan, columns: await select(plan.columns, '列表') };
  const requested = plan.filters?.length;
  const selected = await select(plan.filters ?? [], '筛选');
  plan.filters = standalone ? selected : [];
  if (!plan.columns.length) {
    omit(d.missing, 'setting', '列表', name, '没有匹配的列，保留原配置');
    return;
  }
  const ordered = plan.columns.map((c: Obj) => c.path) as string[];
  const existing = columns(table);
  ensure(
    existing.every((c) => ordered.includes(columnName(c))) &&
      new Set(existing.map(columnName)).size === existing.length,
    '配置未覆盖原有列或原有列重复，已停止',
  );
  const specs: Obj[] = [...plan.columns, ...plan.filters];
  const aliases = specs.map((_, i) => 'f' + i);
  const key = 'table-' + stableId(uid(d.root), uid(b));
  // 先沿用 1.7 模板生成节点，再按路径填充真实的关联属性键和目标表字段。
  const seed: Obj = compile(
    {
      key,
      title: '列表',
      dataSource: 'main',
      collection: name,
      rowKey: 'id',
      pageSize: 100,
      columns: aliases.map((field) => ({ field, title: field, width: 140 })),
      filters: Object.fromEntries(aliases.map((k) => [k, '$eq'])),
      create: aliases,
      edit: aliases,
      import: aliases,
      export: aliases,
    },
    true,
  );
  const tab = kids(seed.schema)[0],
    filtersRow = tab.properties.filters;
  const original = kids(kids(tab.properties.list)[0])[0];
  const sample = child(original, 'HighPerformanceTable');
  const grid = parent(d.root, parent(d.root, parent(d.root, b)));
  ensure(component(grid) === 'Grid' && kids(d.root).includes(grid), '只支持直接放在页签下的表格');
  const schemaCols: Obj[] = [];
  for (const [i, col] of (plan.columns as Obj[]).entries()) {
    const { path, title } = col;
    const resolved = await resolve(path);
    ensure(!resolved.field.target, '列需要指定关联表的末级字段');
    const w = width(col.width ?? 150);
    const current = existing.find((c) => columnName(c) === path);
    if (current) {
      ensure(
        one(bindings(current), '列字段')['x-collection-field'] === resolved.binding,
        '已有列绑定冲突 ' + path,
      );
      d.patch(current, { title, 'x-component-props': { ...current['x-component-props'], width: w } });
      schemaCols.push(current);
    } else {
      const colNode = sample.properties['column_' + aliases[i]],
        f = kids(colNode)[0];
      colNode.title = title;
      colNode['x-component-props'].width = w;
      colNode['x-uid'] = stableId(key, 'column:' + path);
      f['x-uid'] = stableId(key, 'field:' + path);
      f['x-collection-field'] = resolved.binding;
      f['x-component-props'].ellipsis = true;
      colNode.properties = { [path]: f };
      schemaCols.push(colNode);
    }
  }
  // 从后往前找相邻的真实节点作为锚点。已有列的 UID 和自定义显示选项不变。
  let anchor = kids(table).find((c) => c['x-action-column']);
  for (let i = schemaCols.length - 1; i >= 0; i--) {
    const node = schemaCols[i];
    if (!existing.includes(node)) anchor = d.insert(table, 'column_' + uid(node), node, anchor);
    else {
      d.move(node, table, anchor);
      anchor = node;
    }
  }
  if (standalone && plan.filters.length) {
    const search = kids(kids(filtersRow)[0])[0];
    search['x-filter-targets'] = [{ uid: uid(b) }];
    const form = child(search, 'FormV2'),
      query = child(form, 'Grid');
    form['x-component-props'] = { layout: 'horizontal', labelAlign: 'left', colon: false };
    const buttons = child(form, 'ActionBar').properties;
    buttons.search.title = '查询';
    buttons.reset.title = '重置';
    buttons.reset['x-component-props'] = { clearDefaultValue: true };
    const cols = query.properties.conditions.properties;
    query.properties = {};
    const controls = new Map<string, string>();
    for (const [i, spec] of (plan.filters as Obj[]).entries()) {
      const { path, title } = spec;
      const resolved = await resolve(path);
      const col = cols['col_' + aliases[ordered.length + i]],
        n = kids(col)[0];
      const props: Obj = { allowClear: true };
      if (spec.placeholder) props.placeholder = label(spec.placeholder);
      if (resolved.field.interface === 'm2o') {
        const fk = resolved.field;
        const labelField = ident(spec.labelField || 'name');
        await resolve(path + '.' + labelField);
        props.fieldNames = { label: labelField, value: fk.targetKey || 'id' };
        props.multiple = false;
      } else ensure(!spec.labelField, 'labelField 只用于多对一字段');
      const op = operator(resolved.field);
      // 1.7 默认的动态日期控件含三个选择框，在四列布局会遮盖相邻条件。
      if (op === '$dateOn') {
        Object.assign(props, { showTime: false, dateFormat: 'YYYY-MM-DD' });
        controls.set(uid(n), 'DatePicker');
      }
      // 已展示的关联编码在主表中的外键常被隐藏。用独立输入框查询外键，保留产品名称的独立筛选。
      if (resolved.field.uiSchema?.['x-display'] === 'hidden') {
        const matching = m.fields.find(
          (fk: Obj) =>
            fk.type === 'belongsTo' &&
            fk.foreignKey === path &&
            ordered.includes(fk.name + '.' + fk.targetKey),
        );
        ensure(matching && resolved.field.interface === 'input', '隐藏字段不支持直接查询 ' + path);
        controls.set(uid(n), 'Input');
      }
      Object.assign(n, {
        title,
        required: false,
        default: null,
        'x-collection-field': resolved.binding,
        'x-filter-operator': op,
        'x-component-props': props,
        'x-decorator-props': { label: title },
      });
      col.properties = { [path]: n };
      const rowName = 'conditions_' + Math.floor(i / perRow);
      const row = (query.properties[rowName] ??= {
        type: 'void',
        'x-component': 'Grid.Row',
        'x-uid': stableId(key, rowName),
        properties: {},
      });
      row.properties['col_' + i] = col;
    }
    const other = filterBlocks(d.root, b);
    const previous = revision(search);
    for (const [id, type] of controls) byId(search, id)['x-component'] = type;
    if (other.length) {
      const current = one(other, '查询区');
      if (revision(current) === previous)
        for (const [id, type] of controls) d.patch(byId(current, id), { 'x-component': type });
      ensure(revision(current) === revision(search), '已有查询区与蓝图不同，请单独调整，已保留现状');
    } else d.insert(grid, 'filters_' + uid(b), filtersRow, parent(d.root, parent(d.root, b)));
  }
  const attrs = plan.columns.map((x: Obj) => ({ title: x.title, dataIndex: x.path.split('.') }));
  if (plan.advanced !== false && !has('filter'))
    omit(d.missing, 'button', '筛选', 'filter', '现有表格没有筛选按钮');
  else if (plan.advanced !== false) {
    const a = findAction(b, 'filter');
    const targets =
      !standalone && requested
        ? selected.map((x) => ({ title: x.title, dataIndex: x.path.split('.') }))
        : attrs;
    const configColumns = targets.map((x: Obj) => ({ ...x, isEnter: true, clearValueOnEnter: false }));
    const currentA = a['x-component-props']?.configColumns ?? [];
    const currentB = b['x-component-props']?.configColumns ?? [];
    ensure(
      !currentA.length || !currentB.length || stable(currentA) === stable(currentB),
      '表内筛选两处配置不一致，请先核对',
    );
    const original = currentA.length ? currentA : currentB;
    const extra = configColumns.filter(
      (x: Obj) => !original.some((v: Obj) => stable(x.dataIndex) === stable(v.dataIndex)),
    );
    for (const node of [b, a]) {
      const props = node['x-component-props'] || {};
      if (extra.length || original.length)
        d.patch(node, { 'x-component-props': { ...props, configColumns: [...original, ...extra] } });
    }
  }
  if (plan.exportTitle) {
    if (!optionalButton(d.missing, plugins, 'export', '导出')) return;
    if (!has('export')) {
      omit(d.missing, 'button', '导出', 'export', '现有表格没有导出按钮');
      return;
    }
    const a = findAction(b, 'export');
    if (component(a) !== 'ExportAttachmentAction') {
      omit(d.missing, 'button', '导出', 'export', '现有导出组件未适配');
      return;
    }
    const prior = a['x-action-settings'] || {};
    const settings = {
      ...prior,
      exportMode: prior.exportMode ?? 'auto',
      exportMain: prior.exportMain ?? false,
      exportTitle: plan.exportTitle,
      exportSettings: attrs.map((v: Obj, i: number) => ({
        ...v,
        width: Math.ceil(width(plan.columns[i].width ?? 150) / 7),
      })),
    };
    ensure(!prior.exportSettings?.length || stable(settings) === stable(prior), '已有导出配置存在差异');
    d.patch(a, { 'x-action-settings': settings });
  }
}
