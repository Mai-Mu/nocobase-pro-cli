import { type Obj, type Opt, ensure, stable, ident } from './config.js';
import { Api } from './http.js';
import { Draft } from './edit.js';
import { compile, stableId } from './template.cjs';
import { width, label, count } from './factory.js';
import { omit, optionalButton, placement, reportButtons } from './policy.js';
import {
  UnsupportedPath,
  tableFilterDepth,
  depthReason,
  actionNodes,
  actionType,
  tableDefaults,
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
  columnField,
  filterBlocks,
  parent,
  kids,
  walk,
  keyOf,
  revision,
} from './tree.js';
import { requirePlugins } from './create.js';
import {
  attachDetails,
  relatedAction,
  detailHeading,
  detailTable,
  currentDetailActions,
} from './pages/details.js';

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
async function detailColumns(
  resolve: ReturnType<typeof resolver>,
  d: Draft,
  path: string,
  title: string,
  specs: Obj[],
) {
  fields(specs, ['path', 'title', 'width']);
  const lines: Obj[] = [];
  for (const col of specs) {
    try {
      const leaf = await resolve(path + '.' + col.path, true);
      if (leaf.field.target || leaf.field.uiSchema?.['x-display'] === 'hidden')
        throw new UnsupportedPath('需要可见末级字段');
      lines.push({ ...col, width: width(col.width ?? 140), binding: leaf.binding });
    } catch (e) {
      if (!(e instanceof UnsupportedPath)) throw e;
      omit(d.missing, 'field', title, col.path, e.message);
    }
  }
  return lines;
}

// 只修补当前记录模板的缺项，不能把其他记录或关联记录区块重绑为当前记录。
export function completeCurrentDetails(api: Api, d: Draft, o: Opt) {
  const provider = byId(d.root, ident(o.block)),
    name = modelName(provider);
  const p = provider['x-decorator-props'];
  ensure(
    deco(provider) === 'DetailsBlockProvider' &&
      component(provider) === 'CardItem' &&
      p?.action === 'get' &&
      p.readPretty === true &&
      p.dataSource === 'main' &&
      !p.association &&
      !p.resource &&
      !p.params &&
      provider['x-use-decorator-props'] === 'useDetailsDecoratorProps' &&
      provider['x-acl-action'] === name + ':get',
    '仅支持主库当前记录详情',
  );
  guardModel(api.target, name);
  let current = parent(d.root, provider),
    inView = false;
  while (
    current !== d.root &&
    !deco(current)?.endsWith('BlockProvider') &&
    deco(current) !== 'PerformanceTableProvider'
  ) {
    if (actionType(current) === 'view') inView = true;
    current = parent(d.root, current);
  }
  ensure(
    inView &&
      deco(current) === 'PerformanceTableProvider' &&
      modelName(current) === name &&
      current['x-decorator-props'].dataSource === 'main' &&
      !current['x-decorator-props'].association,
    '详情与当前行的表格绑定不一致',
  );
  const details = child(provider, 'Details'),
    grid = child(details, 'Grid');
  ensure(
    details['x-read-pretty'] === true &&
      details['x-use-component-props'] === 'useDetailsProps' &&
      grid['x-initializer'] === 'details:configureFields',
    '详情字段区不匹配',
  );
  d.models.add(name);
  const bars = kids(details).filter((n) => component(n) === 'ActionBar');
  if (bars.length) {
    ensure(
      bars.length === 1 && bars[0]['x-initializer'] === 'details:configureActions',
      '已有自定义操作区，保留原配置',
    );
    return;
  }
  const key = stableId(uid(details), 'current-detail-actions');
  d.insert(details, 'actions_' + key, { ...currentDetailActions(), 'x-uid': key });
}

// 仅调整指定详情中的现有一对多子表。重复运行保留用户配置的列、标题、宽度和 UID。
export async function configureSubtables(api: Api, d: Draft, o: Opt, plan: Obj) {
  ensure(
    plan &&
      Object.keys(plan).every((k) => ['collection', 'subtables'].includes(k)) &&
      Array.isArray(plan.subtables) &&
      plan.subtables.length,
    '需要指定详情子表清单',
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
  const m = await api.collection(name),
    resolve = resolver(api, m);
  const targeted = new Set<string>();
  const rows = new Map<Obj, Set<Obj>>();
  for (const item of plan.subtables) {
    ensure(
      item && Object.keys(item).every((k) => ['uid', 'path', 'columns'].includes(k)),
      '详情子表配置无效',
    );
    const field = byId(b, ident(item.uid)),
      path = item.path;
    ensure(!targeted.has(uid(field)), '重复指定详情字段');
    targeted.add(uid(field));
    const col = parent(b, field),
      row = parent(b, col),
      grid = parent(b, row);
    const details = parent(b, grid),
      provider = parent(b, details);
    ensure(
      component(col) === 'Grid.Col' &&
        component(row) === 'Grid.Row' &&
        component(grid) === 'Grid' &&
        component(details) === 'Details' &&
        deco(provider) === 'DetailsBlockProvider' &&
        modelName(provider) === name &&
        provider['x-decorator-props'].dataSource === 'main' &&
        provider['x-decorator-props'].action === 'get' &&
        (details['x-read-pretty'] === true || provider['x-decorator-props'].readPretty === true),
      '仅支持主表只读详情区块',
    );
    ensure(
      component(field) === 'CollectionField' && deco(field) === 'FormItem' && keyOf(col, field) === path,
      '字段路径不符',
    );
    const relation = await resolve(path);
    ensure(
      relation.field.type === 'hasMany' &&
        relation.field.target &&
        relation.binding === field['x-collection-field'],
      '一对多关联绑定不符',
    );
    const table = one(
      kids(field).filter((n) =>
        ['AssociationField.SubTable', 'AssociationField.SubTableV2'].includes(component(n)),
      ),
      '详情子表',
    );
    const props = field['x-component-props'] || {};
    ensure('AssociationField.' + props.mode === component(table), '子表组件与模式不符');
    d.patch(table, { 'x-component': 'AssociationField.SubTableV2' });
    d.patch(field, {
      'x-component-props': { ...props, mode: 'SubTableV2' },
      'x-decorator-props': { ...field['x-decorator-props'], showTitle: false },
    });
    if (!rows.has(grid)) rows.set(grid, new Set());
    rows.get(grid)!.add(row);
    if (item.columns !== undefined) {
      const lines = await detailColumns(resolve, d, path, path, item.columns);
      for (const line of lines) {
        if (columns(table).some((c) => columnName(c) === line.path)) continue;
        const column = kids(detailTable([line]))[0];
        const key = stableId(uid(table), line.path);
        walk(column).forEach((n, i) => (n['x-uid'] = stableId(key, 'cell-' + i)));
        d.insert(table, 'column_' + key, column);
      }
    }
  }
  for (const [grid, selected] of rows) {
    const all = kids(grid);
    for (const [i, row] of all.entries()) {
      if (!selected.has(row) || selected.has(all[i - 1])) continue;
      if (
        i &&
        walk(all[i - 1]).some(
          (n) => component(n) === 'Divider' && n['x-component-props']?.children === '明细',
        )
      )
        continue;
      const heading = detailHeading();
      walk(heading).forEach((n, j) => (n['x-uid'] = stableId(uid(row), 'heading-' + j)));
      d.insert(grid, 'heading_' + uid(heading), heading, row);
    }
  }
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
          'defaults',
          'pageSize',
          'detailsLink',
          'detailsTitle',
          'linkExisting',
          'relatedView',
          'exportTitle',
          'ensureExport',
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
  const existing = columns(table);
  const existingAssociation = (path: string, f: Obj) =>
    f.type === 'belongsTo' && existing.some((c) => columnName(c) === path);
  const perRow = count(plan.perRow ?? 4);
  fields(plan.columns, ['path', 'title', 'width', 'labelField']);
  if (plan.filters !== undefined) {
    ensure(Array.isArray(plan.filters), 'filters 应为数组');
    if (plan.filters.length) fields(plan.filters, ['path', 'title', 'placeholder', 'labelField']);
  }
  for (const key of ['advanced', 'defaults', 'ensureExport', 'linkExisting'])
    ensure(plan[key] === undefined || typeof plan[key] === 'boolean', key + ' 必须是布尔值');
  if (plan.pageSize !== undefined)
    ensure(
      Number.isInteger(plan.pageSize) && plan.pageSize >= 1 && plan.pageSize <= 200,
      '每页条数应在 1 到 200 之间',
    );
  if (plan.exportTitle !== undefined) label(plan.exportTitle);
  if (plan.detailsLink !== undefined) ident(plan.detailsLink, '详情入口');
  ensure(!plan.linkExisting || plan.detailsLink, 'linkExisting 需要指定 detailsLink');
  if (plan.detailsTitle !== undefined) {
    ensure(plan.detailsLink, 'detailsTitle 需要指定 detailsLink');
    label(plan.detailsTitle);
  }
  ensure(!plan.ensureExport || plan.exportTitle, '补导出按钮需要 exportTitle');
  const plugins = await requirePlugins(api, ['high-performance-table']);
  const m = await api.collection(name),
    resolve = resolver(api, m);
  const standalone = placement(plan.filterPlacement) === 'form';
  const multi = new Map<string, string>();
  const has = (kind: string) => actionNodes(b).some((n) => actionType(n) === kind);
  const select = async (items: Obj[], section: string) => {
    const result: Obj[] = [];
    for (const item of items) {
      let path = item.path;
      try {
        const { field: f } = await resolve(path, section === '筛选' && !standalone);
        if (section === '列表' && f.type === 'belongsToMany' && f.interface === 'm2m' && item.labelField) {
          guardModel(api.target, f.target);
          const target = await api.collection(f.target);
          const leaf = await resolver(api, target)(ident(item.labelField, '关联标题字段'));
          if (
            (f.targetKey || 'id') !== 'id' ||
            !target.fields.some((v: Obj) => v.name === 'id' && v.primaryKey) ||
            leaf.field.target ||
            leaf.field.uiSchema?.['x-display'] === 'hidden' ||
            ['password', 'token'].includes(leaf.field.interface)
          )
            throw new UnsupportedPath('多对多展示需要可见末级字段和 id 主键');
          multi.set(path, leaf.binding);
        } else if (section === '列表' && f.type === 'hasMany' && f.interface === 'o2m' && item.labelField) {
          const parts = item.labelField.split('.');
          for (const key of parts) ident(key, '明细标题字段');
          const leaf = await resolve([path, ...parts].join('.'), true);
          if (leaf.field.target || leaf.field.uiSchema?.['x-display'] === 'hidden')
            throw new UnsupportedPath('明细标题必须为可见末级字段');
          const target = await api.collection(f.target);
          if (!target.fields.some((col: Obj) => col.name === 'id' && col.primaryKey))
            throw new UnsupportedPath('明细表需要 id 主键');
          multi.set(path, leaf.binding);
        } else if (section === '列表' && f.target && !existingAssociation(path, f))
          throw new UnsupportedPath('请选择关联表末级字段');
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
  const toolbar = child(original, 'ActionBar').properties;
  const grid = parent(d.root, parent(d.root, parent(d.root, b)));
  ensure(component(grid) === 'Grid' && kids(d.root).includes(grid), '只支持直接放在页签下的表格');
  const schemaCols: Obj[] = [];
  for (const [i, col] of (plan.columns as Obj[]).entries()) {
    const { path, title } = col;
    const resolved = await resolve(path);
    ensure(
      !resolved.field.target || existingAssociation(path, resolved.field) || multi.has(path),
      '列需要指定关联表的末级字段',
    );
    const w = width(col.width ?? 150);
    const current = existing.find((c) => columnName(c) === path);
    if (multi.has(path)) {
      if (current)
        ensure(
          columnField(current)['x-component-props']?.fieldNames?.label === col.labelField,
          '已有明细列的显示字段不同',
        );
    } else if (col.labelField !== undefined) {
      const labelField = ident(col.labelField, '关联显示字段');
      ensure(
        current &&
          resolved.field.type === 'belongsTo' &&
          columnField(current)['x-component-props']?.fieldNames?.label === labelField,
        'labelField 必须匹配已有多对一列的显示字段',
      );
      const leaf = await resolve(path + '.' + labelField);
      ensure(
        !leaf.field.target && leaf.field.uiSchema?.['x-display'] !== 'hidden',
        '关联显示字段必须为可见末级字段',
      );
    }
    if (current) {
      ensure(columnField(current)['x-collection-field'] === resolved.binding, '已有列绑定冲突 ' + path);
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
      if (multi.has(path))
        Object.assign(f['x-component-props'], {
          size: 'small',
          multiple: true,
          fieldNames: { label: col.labelField, value: 'id' },
        });
      colNode.properties = { [path]: f };
      schemaCols.push(colNode);
    }
  }
  // 新列随节点一起写入。旧列只允许显式给没有弹窗的普通字段追加详情。
  if (plan.detailsLink) {
    const link = schemaCols.find((c) => columnName(c) === plan.detailsLink);
    if (!link) omit(d.missing, 'setting', '详情入口', plan.detailsLink, '未找到对应列表列');
    else {
      const source = columnField(link),
        prior = source['x-component-props'] ?? {};
      const keep =
        existing.includes(link) &&
        (!plan.linkExisting ||
          kids(source).length ||
          source['x-action-context'] ||
          prior.enableLink !== undefined ||
          prior.openMode ||
          source['x-action'] ||
          component(source) !== 'CollectionField' ||
          source['x-read-pretty'] !== true);
      if (keep) {
        if (!prior.enableLink || !kids(source).some((n) => actionType(n) === 'view'))
          omit(d.missing, 'setting', '详情入口', plan.detailsLink, '保留已有列的显示与弹窗设置');
      } else {
        ensure(
          m.fields.some((f: Obj) => f.name === 'id' && f.primaryKey) &&
            m.fields.filter((f: Obj) => f.primaryKey).length === 1 &&
            (!m.filterTargetKey || [m.filterTargetKey].flat().join(',') === 'id'),
          '详情仅支持以 id 定位记录',
        );
        const built = existing.includes(link) ? structuredClone(schemaCols) : schemaCols;
        attachDetails(built, m, plan.detailsLink, plan.detailsTitle ?? '详情', 'drawer', multi);
        if (existing.includes(link)) {
          const fresh = columnField(built[schemaCols.indexOf(link)]);
          d.insert(source, 'view', fresh.properties.view);
          d.patch(source, {
            'x-component-props': fresh['x-component-props'],
            'x-action-context': fresh['x-action-context'],
          });
        }
      }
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
  if (plan.pageSize !== undefined) {
    const provider = b['x-decorator-props'];
    d.patch(b, {
      'x-decorator-props': { ...provider, params: { ...provider.params, pageSize: plan.pageSize } },
    });
  }
  if (plan.defaults) {
    for (const kind of tableDefaults) {
      if (has(kind)) continue;
      const button = toolbar[kind];
      if (kind === 'filter')
        button['x-component-props'].configColumns = b['x-component-props']?.configColumns ?? [];
      d.insert(child(b, 'ActionBar'), kind, button);
    }
  }
  if (plan.relatedView !== undefined) {
    const spec = plan.relatedView;
    ensure(
      spec && Object.keys(spec).every((k) => ['path', 'columns', 'title'].includes(k)),
      '关联查看配置无效',
    );
    const path = ident(spec.path),
      title = label(spec.title);
    fields(spec.columns, ['path', 'title', 'width']);
    const actionKey = 'related_' + stableId(key, path);
    const bar = kids(table).find((n) => n['x-action-column'] === 'actions');
    const old = bar && child(bar, 'Space').properties?.[actionKey];
    if (old)
      ensure(
        actionType(old) === 'view' && old.title === title && uid(old) === stableId(actionKey, 'action'),
        '已有查看操作冲突',
      );
    else if (actionNodes(b).some((n) => n.title === title))
      omit(d.missing, 'setting', '关联查看', path, '保留已有同名操作');
    else {
      const relation = m.fields.find((f: Obj) => f.name === path && f.type === 'hasMany' && f.target);
      if (!relation) omit(d.missing, 'button', '关联查看', title, '缺少一对多关联');
      else {
        const lines = await detailColumns(resolve, d, path, title, spec.columns);
        if (!lines.length) omit(d.missing, 'button', '关联查看', title, '没有可展示的明细字段');
        else {
          const action = relatedAction(actionKey, name, path, title, lines);
          if (bar) {
            const space = child(bar, 'Space');
            if (!kids(space).length)
              d.patch(bar, {
                'x-component-props': { width: 148, fixed: 'right', ...bar['x-component-props'] },
              });
            d.insert(space, actionKey, action);
          } else {
            const row = sample.properties.rowActions;
            row.title = '操作';
            row['x-component-props'].width = 148;
            child(row, 'Space').properties = { [actionKey]: action };
            d.insert(table, 'rowActions', row);
          }
        }
      }
    }
  }
  const single = plan.columns.filter((x: Obj) => !multi.has(x.path));
  const attrs = single.map((x: Obj) => ({
    title: x.title,
    dataIndex: x.labelField ? [...x.path.split('.'), x.labelField] : x.path.split('.'),
  }));
  if (plan.advanced !== false && !has('filter'))
    omit(d.missing, 'button', '筛选', 'filter', '现有表格没有筛选按钮');
  else if (plan.advanced !== false) {
    const a = findAction(b, 'filter');
    const targets =
      !standalone && requested
        ? selected.map((x) => ({ title: x.title, dataIndex: x.path.split('.') }))
        : attrs;
    const configColumns = targets
      .filter((x: Obj) => {
        if (x.dataIndex.length <= tableFilterDepth + 1) return true;
        omit(d.missing, 'field', '筛选', x.dataIndex.join('.'), depthReason);
        return false;
      })
      .map((x: Obj) => ({ ...x, isEnter: true, clearValueOnEnter: false }));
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
  if (plan.exportTitle && optionalButton(d.missing, plugins, 'export', '导出')) {
    for (const path of multi.keys())
      omit(d.missing, 'field', '导出', path, '多值明细只在页面展示，避免展开后重复主表数量');
    const a = has('export') ? findAction(b, 'export') : undefined;
    if (!attrs.length) omit(d.missing, 'button', '导出', 'export', '没有单值导出列');
    else if (!a && !plan.ensureExport) omit(d.missing, 'button', '导出', 'export', '现有表格没有导出按钮');
    else if (a && component(a) !== 'ExportAttachmentAction')
      omit(d.missing, 'button', '导出', 'export', '现有导出组件未适配');
    else {
      const prior = a?.['x-action-settings'] || {};
      ensure(new Set(attrs.map((v: Obj) => v.title)).size === attrs.length, '导出列标题重复');
      ensure(new Set(attrs.map((v: Obj) => v.dataIndex.join('.'))).size === attrs.length, '导出字段重复');
      const settings = {
        ...prior,
        exportMode: prior.exportMode ?? 'auto',
        exportMain: prior.exportMain ?? false,
        exportTitle: plan.exportTitle,
        exportSettings: attrs.map((v: Obj, i: number) => ({
          ...v,
          width: Math.ceil(width(single[i].width ?? 150) / 7),
        })),
      };
      ensure(!prior.exportSettings?.length || stable(settings) === stable(prior), '已有导出配置存在差异');
      if (a) d.patch(a, { 'x-action-settings': settings });
      else
        d.insert(child(b, 'ActionBar'), 'exportFile', {
          ...toolbar.exportFile,
          'x-action-settings': settings,
        });
    }
  }
  reportButtons(d.missing, plan.buttons, b);
}
