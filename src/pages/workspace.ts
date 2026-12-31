import { type Obj, ensure, ident } from '../config.js';
import type { Api } from '../http.js';
import { blank, label, stableId } from '../factory.js';
import { emptyBlock, ungroupInteger } from '../widgets.js';
import { requirePlugins } from '../create.js';
import {
  guardModel,
  pageReader,
  verify,
  child,
  kids,
  uid,
  walk,
  entries,
  columns,
  field,
  component,
  formGrid,
  columnField,
  columnName,
  one,
  resolver,
  actionType,
  UnsupportedPath,
} from '../tree.js';
import { type Missing, omit } from '../policy.js';
import { readonlyPage } from './readonly.js';
import { attachDetails } from './details.js';
import { node, checkKeys, formRows, validateScope, type Context, type Scope } from './forms.js';
import { matrixBlock } from './matrix.js';
import { summaryBlock } from './rollup.js';

/** 原生弹窗内嵌单独的列表、权限与操作上下文。行按钮的来源由实际父记录提供。 */
export function listPopup(title: string, block: Obj, owner: string, row: boolean) {
  const collection = block['x-decorator-props'].collection;
  const instance = 'body_' + uid(block);
  return node(
    row ? 'Action.Link' : 'Action',
    {
      title: label(title),
      'x-action': 'customize:popup',
      'x-toolbar': 'ActionSchemaToolbar',
      'x-settings': 'actionSettings:popup',
      'x-decorator': 'PopupActionDecorator',
      'x-acl-action': collection + ':list',
      'x-action-context': { collection: owner, dataSource: 'main' },
      ...(row ? { 'x-designer-props': { linkageAction: true } } : { 'x-align': 'right' }),
      'x-component-props': { openMode: 'drawer', openSize: 'large', refreshDataBlockRequest: true },
    },
    {
      drawer: node(
        'Action.Container',
        { title, 'x-component-props': { className: 'nb-action-popup' } },
        {
          tabs: node(
            'Tabs',
            { 'x-initializer': 'popup:addTab' },
            {
              [instance]: node(
                'Tabs.TabPane',
                { title, 'x-designer': 'Tabs.Designer' },
                {
                  grid: node(
                    'Grid',
                    { 'x-initializer': 'popup:common:addBlock' },
                    {
                      row: node('Grid.Row', {}, { col: node('Grid.Col', {}, { [instance]: block }) }),
                    },
                  ),
                },
              ),
            },
          ),
        },
      ),
    },
  );
}

// 子表、表单和多次引用的列表使用独立、可重建的实例标识。
export function stamp(n: Obj, key: string, path: string) {
  n['x-uid'] = stableId(key, path);
  for (const [name, c] of entries(n)) stamp(c, key, path + '/' + name);
}
function configureAction(action: Obj, rows: Obj, title: string, caption: string, key: string) {
  action.title = caption;
  action['x-component-props'].openSize = 'large';
  const popup = child(action, 'Action.Container');
  popup.title = title + ' · ' + caption;
  const tabs = child(popup, 'Tabs'),
    pane = kids(tabs)[0];
  pane.title = popup.title;
  tabs.properties = { ['form_' + stableId(key, caption)]: pane };
  formGrid(action).properties = rows;
  const submit = one(
    walk(action).filter((v) => v['x-action'] === 'submit'),
    '保存按钮',
  );
  submit.title = '保存';
}

/** 仅接受字段清单和已检查的关联，复用只读列表、当前记录详情及平台表单模板。 */
export async function documentTable(ctx: Context, key: string, spec: Obj, scope?: Scope) {
  checkKeys(
    spec,
    'title collection columns filters dataScope sort pageSize detailsLink form toolbar rowActions editableWhen create edit exportTitle exportLines displayOnlyRelations quickCreate summary',
    '业务列表',
  );
  const {
    collection,
    title,
    columns: list,
    filters,
    detailsLink,
    pageSize = 10,
    sort,
    form,
    editableWhen,
  } = spec;
  guardModel(ctx.api.target, collection);
  const m = await ctx.api.collection(collection);
  const filter = scope ? await validateScope(ctx.api, m, scope) : undefined;
  ensure(
    spec.dataScope === undefined || (spec.create === false && spec.edit === false),
    '固定范围仅用于明确关闭新增和编辑的工作区列表',
  );
  ensure(Array.isArray(list) && list.length > 0, '业务列表需要列');
  const seen = new Set<string>(),
    repeat: Obj[] = [];
  const ungrouped = new Set<string>();
  const first = list
    .filter((col: Obj) => {
      if (!seen.has(col.path)) {
        seen.add(col.path);
        return true;
      }
      ensure(
        col.labelField && field(m, col.path).type === 'hasMany',
        '只有明细标题字段不同才能重复显示同一关联',
      );
      checkKeys(col, 'path title width labelField', '明细展示列');
      repeat.push(col);
      return false;
    })
    .map(({ noGrouping, ...col }: Obj) => {
      ensure(noGrouping === undefined || typeof noGrouping === 'boolean', 'noGrouping 应为布尔值');
      if (noGrouping) ungrouped.add(col.path);
      return col;
    });
  const { plan, missing } = await readonlyPage(
    ctx.api,
    m,
    {
      key: 'r-' + stableId(key, 'list'),
      title,
      view: 'readonly',
      collection,
      columns: first,
      filters,
      dataScope: spec.dataScope,
      pageSize,
      sort,
      exportTitle: spec.exportTitle,
    },
    ctx.plugins,
  );
  if (!plan) {
    ctx.missing.push(...missing);
    return;
  }
  const block = plan.block as Obj;
  delete block['x-component-props'].heightMode;
  const config = block['x-decorator-props'];
  // 当前来源行和业务状态必须同时满足，不能用其中一个覆盖另一个。
  if (filter) config.params.filter = { $and: [...filter.$and, ...(config.params.filter?.$and ?? [])] };
  const bar = child(block, 'ActionBar'),
    table = child(block, 'HighPerformanceTable');
  const resolve = resolver(ctx.api, m);
  const exporter = kids(bar).find((a) => actionType(a) === 'export');
  const exported = new Set<string>();
  const displayOnly = new Set<string>();
  if (spec.displayOnlyRelations !== undefined) {
    ensure(
      spec.exportTitle && Array.isArray(spec.displayOnlyRelations) && spec.displayOnlyRelations.length,
      '仅展示关联需要导出标题和多对多字段清单',
    );
    for (const path of spec.displayOnlyRelations) {
      ident(path);
      ensure(
        seen.has(path) &&
          !displayOnly.has(path) &&
          field(m, path).type === 'belongsToMany' &&
          field(m, path).interface === 'm2m' &&
          list.some((c: Obj) => c.path === path && c.labelField),
        '仅展示关联必须是已配置的多对多展示列且不得重复',
      );
      displayOnly.add(path);
    }
  }
  if (spec.exportLines !== undefined) {
    ensure(
      spec.exportTitle && Array.isArray(spec.exportLines) && spec.exportLines.length,
      '明细导出需要导出标题和字段',
    );
    if (exporter) {
      const attrs = exporter['x-action-settings'].exportSettings;
      for (const col of spec.exportLines) {
        checkKeys(col, 'path title', '明细导出');
        const [ref, ...rest] = col.path.split('.');
        ensure(
          rest.length > 0 &&
            rest.length <= 2 &&
            field(m, ref).type === 'hasMany' &&
            form.lines?.some(
              (line: Obj) => line.path === ref && line.columns.some((v: any) => (v.path ?? v) === rest[0]),
            ),
          '只能导出已声明的明细列',
        );
        try {
          const leaf = (await resolve(col.path, true)).field;
          ensure(
            !leaf.target &&
              leaf.uiSchema?.['x-display'] !== 'hidden' &&
              !['password', 'token'].includes(leaf.interface),
            '明细导出只支持可见普通字段',
          );
          ensure(
            !attrs.some((a: Obj) => a.title === col.title || a.dataIndex.join('.') === col.path),
            '导出列重复',
          );
          attrs.push({ title: label(col.title), dataIndex: col.path.split('.'), width: 22 });
          exported.add(ref);
        } catch (e) {
          if (!(e instanceof UnsupportedPath)) throw e;
          omit(ctx.missing, 'field', title + ' 导出', col.path, e.message);
        }
      }
      ensure(exported.size <= 1, '同一张表只允许展开一组明细导出');
      exporter['x-action-settings'].exportMain = false;
    }
  }
  for (const item of missing) {
    if (item.section === '导出' && item.kind === 'field' && exported.has(item.item)) continue;
    if (
      item.section === '导出' &&
      item.kind === 'field' &&
      displayOnly.has(item.item) &&
      item.reason === '多值明细只在页面展示，避免展开后重复主表数量'
    )
      continue;
    ctx.missing.push({ ...item, section: title + ' ' + item.section });
  }
  if (repeat.length) {
    const rebuilt: Obj = {};
    for (const [i, spec] of list.entries()) {
      const original = columns(table).find((c) => columnName(c) === spec.path);
      if (!original) continue;
      const next = structuredClone(original);
      if (repeat.includes(spec)) {
        try {
          const leaf = await resolve(spec.path + '.' + ident(spec.labelField), true);
          ensure(
            !leaf.field.target && leaf.field.uiSchema?.['x-display'] !== 'hidden',
            '明细列需要可见末级字段',
          );
        } catch (e) {
          if (!(e instanceof UnsupportedPath)) throw e;
          omit(ctx.missing, 'field', title, spec.labelField, e.message);
          continue;
        }
        next.title = label(spec.title);
        ensure(Number.isInteger(spec.width) && spec.width >= 60 && spec.width <= 800, '明细列宽无效');
        next['x-component-props'].width = spec.width;
        columnField(next)['x-component-props'].fieldNames.label = spec.labelField;
      }
      rebuilt['column_' + i] = next;
    }
    table.properties = rebuilt;
  }
  const cols = columns(table);
  const seed = emptyBlock('w-' + stableId(key, 'controls'), collection);
  const row = seed.actionColumn;
  row.title = '操作';
  const buttons = child(row, 'Space').properties;
  const forms = await formRows(ctx, m, form, 'view');
  if (forms && attachDetails(cols, m, ident(detailsLink), label(title + ' · 详情'), 'drawer')) {
    const link = cols.find((c) => columnName(c) === detailsLink)!;
    link['x-component-props'].fixed = 'left';
    const details = one(
      walk(columnField(link)).filter((n) => component(n) === 'Details'),
      '当前记录',
    );
    child(details, 'Grid').properties = forms;
    if (spec.summary) {
      const pane = one(kids(child(child(columnField(link), 'Action.Container'), 'Tabs')), '详情页签');
      const main = child(pane, 'Grid');
      const summary = await summaryBlock(ctx, m, spec.summary);
      main.properties = {
        summary: node('Grid.Row', {}, { col: node('Grid.Col', {}, { summary }) }),
        ...main.properties,
      };
    }
  } else omit(ctx.missing, 'setting', title, detailsLink, '缺少编号链接或详情字段');
  for (const flag of ['create', 'edit'])
    ensure(spec[flag] === undefined || typeof spec[flag] === 'boolean', '新增和编辑开关需为布尔值');
  if (spec.create !== false) {
    const rows = await formRows(ctx, m, form, 'create', scope);
    if (rows) {
      configureAction(seed.createAction, rows, title, '新增', key);
      bar.properties.create = seed.createAction;
      if (spec.quickCreate && !scope) {
        const shortcut = spec.quickCreate;
        checkKeys(shortcut, 'title field value', '快捷新增');
        const caption = label(shortcut.title);
        ensure(caption !== '新增' && !kids(bar).some((btn) => btn.title === caption), '快捷新增标题重复');
        const preset = field(m, ident(shortcut.field));
        ensure(
          preset.interface === 'select' && preset.uiSchema.enum.some((e: Obj) => e.value === shortcut.value),
          '快捷新增需要单选字段的有效值',
        );
        const quick = structuredClone(seed.createAction);
        const layout = structuredClone(rows);
        const target = one(
          walk({ properties: layout }).filter(
            (control) => control['x-collection-field'] === collection + '.' + preset.name,
          ),
          '快捷新增字段',
        );
        ensure(
          !target['x-disabled'] && !target['x-reactions'] && !target['x-visible'],
          '快捷新增只允许预填普通可编辑的单选字段',
        );
        target.default = label(shortcut.value);
        target['x-disabled'] = true;
        delete target.required;
        configureAction(quick, layout, title, caption, key);
        quick['x-action'] = 'customize:popup';
        quick['x-settings'] = 'actionSettings:popup';
        quick['x-component-props'].type = 'default';
        delete quick['x-component-props'].component;
        bar.properties.quickCreate = quick;
      }
    }
  }
  if (spec.edit !== false) {
    const rows = await formRows(ctx, m, form, 'update', scope);
    if (rows) {
      configureAction(seed.editAction, rows, title, '编辑', key);
      if (editableWhen) {
        checkKeys(editableWhen, 'field values', '可编辑条件');
        const state = field(m, editableWhen.field);
        ensure(
          state.interface === 'select' &&
            Array.isArray(editableWhen.values) &&
            editableWhen.values.length > 0 &&
            editableWhen.values.every(
              (v: string) => label(v) && state.uiSchema.enum.some((s: Obj) => s.value === v),
            ),
          '编辑状态不属于单选字段',
        );
        // 1.7 行操作的记录变量是 $nRecord。原生 basic 规则由轻量态和正式 Action 一起解析。
        seed.editAction['x-linkage-rules'] = [
          {
            conditionType: 'basic',
            condition: { $and: editableWhen.values.map((v: string) => ({ [state.name]: { $ne: v } })) },
            actions: [{ operator: 'disabled' }],
          },
        ];
      }
      buttons.edit = seed.editAction;
    }
  }
  for (const path of ungrouped) {
    if (!cols.some((c) => columnName(c) === path)) continue;
    ungroupInteger(table, m, path, (item, props) => {
      item['x-component-props'] = { ...item['x-component-props'], ...props };
    });
  }
  return { block, bar, table, buttons, row, m };
}

export async function workspacePage(source: Api, input: Obj, suppliedPage?: string) {
  checkKeys(input, 'view title key collection main tables matrices', '业务页面');
  ensure(input.view === 'workspace', '页面视图错误');
  const { tables, main, key, collection, title, matrices } = input;
  const { route, schema } = blank(key, title);
  const page = ident(suppliedPage ?? route.schemaUid);
  const api = pageReader(source);
  const ctx: Context = {
    api,
    plugins: await requirePlugins(api, ['high-performance-table', 'block-table']),
    missing: [] as Missing[],
  };
  ensure(
    tables && typeof tables === 'object' && !Array.isArray(tables) && Object.keys(tables).length <= 20,
    '需要业务表配置',
  );
  for (const [id, t] of Object.entries<Obj>(tables)) {
    ident(id, '业务表标识');
    guardModel(api.target, t.collection);
  }
  ensure(Object.hasOwn(tables, ident(main)) && tables[main].collection === collection, '主表不一致');
  const used = new Set<string>();
  let instances = 0;
  async function build(
    id: string,
    path: string,
    ancestors: string[],
    scope?: Scope,
  ): Promise<Obj | undefined> {
    ensure(Object.hasOwn(tables, ident(id)), '未定义弹窗列表 ' + id);
    ensure(!ancestors.includes(id) && ancestors.length <= 3 && ++instances <= 24, '弹窗嵌套过深、重复或循环');
    const target = tables[id];
    // 正向查看当前行的关联资料时只能读取，不复用全量入口的新增或修改动作。
    const spec = scope?.via.startsWith('@')
      ? { ...target, create: false, edit: false, rowActions: [] }
      : target;
    used.add(id);
    const data = await documentTable(ctx, stableId(key, path), spec, scope);
    if (!data) return;
    const { block, bar, table, buttons, row, m } = data;
    for (const rowMode of [false, true]) {
      // 进入按行限定的台账后，仅保留当前记录自己的下钻操作，避免嵌套入口退回全量范围。
      const links = (rowMode ? spec.rowActions : scope ? [] : spec.toolbar) ?? [];
      ensure(Array.isArray(links) && links.length <= 6, '每组最多六个业务入口');
      const assigned = new Set<string>();
      for (const link of links) {
        checkKeys(link, rowMode ? 'title table via' : 'title table', '弹窗入口');
        const caption = label(link.title);
        ensure(!assigned.has(caption), '重复入口 ' + caption);
        assigned.add(caption);
        if (rowMode) ensure(typeof link.via === 'string' && link.via, '行入口必须明确反向关联');
        const local = (rowMode ? 'record_' : 'open_') + ident(link.table);
        const actions = rowMode ? buttons : bar.properties;
        ensure(!Object.hasOwn(actions, local), '弹窗列表重复');
        const nested = await build(
          link.table,
          path + '/' + local,
          [...ancestors, id],
          rowMode ? { via: link.via, parent: m } : undefined,
        );
        if (nested) {
          const action = listPopup(caption, nested, m.name, rowMode);
          if (rowMode && link.via.startsWith('@')) {
            const source = field(m, ident(link.via.slice(1)));
            action['x-linkage-rules'] = [
              {
                conditionType: 'basic',
                condition: { $and: [{ [ident(source.foreignKey)]: { $empty: true } }] },
                actions: [{ operator: 'disabled' }],
              },
            ];
          }
          actions[local] = action;
        } else omit(ctx.missing, 'button', spec.title, caption, '弹窗没有可用列');
      }
    }
    if (Object.keys(buttons).length) {
      row['x-component-props'].width = Math.max(
        88,
        Object.values<Obj>(buttons).reduce((sum, btn) => sum + btn.title.length * 16 + 28, 12),
      );
      table.properties.rowActions = row;
    }
    return block;
  }
  let root: Obj | undefined;
  if (matrices !== undefined) {
    ensure(
      Array.isArray(matrices) && matrices.length > 0 && matrices.length <= 6 && matrices[0].table === main,
      '矩阵需从主表开始',
    );
    const panes: Obj = {};
    for (const item of matrices) {
      const id = ident(item.table);
      ensure(!Object.hasOwn(panes, id), '矩阵页签重复');
      const data = await build(id, 'matrix/' + id, []);
      if (!data) continue;
      const popup = listPopup(label(item.action), data, tables[id].collection, false);
      stamp(popup, key, 'matrix/' + id + '/source');
      const sourceColumn = columns(child(data, 'HighPerformanceTable')).find(
        (c) => columnName(c) === tables[id].detailsLink,
      );
      ensure(
        sourceColumn && columnField(sourceColumn)['x-component-props']?.enableLink,
        '矩阵来源必须有编号详情',
      );
      const block = await matrixBlock(
        ctx,
        item,
        tables[id].collection,
        popup,
        page,
        uid(columnField(sourceColumn)),
      );
      panes[id] = node(
        'Tabs.TabPane',
        {
          title: label(item.title),
          'x-designer': 'Tabs.Designer',
          'x-acl-action': tables[id].collection + ':list',
        },
        { ['matrix_' + id]: block },
      );
    }
    if (Object.keys(panes).length)
      root = node(
        'Tabs',
        {
          'x-component-props': {
            style: {
              paddingInline: '16px',
              background: 'var(--colorBgContainer)',
              borderRadius: 'var(--borderRadiusLG)',
            },
          },
        },
        panes,
      );
  } else root = await build(main, 'main', []);
  if (!root) return { missing: ctx.missing };
  ensure(
    Object.keys(tables).every((id) => used.has(id)),
    '存在未引用的列表',
  );
  const grid = kids(schema)[0];
  const row = node('Grid.Row', {}, { col: node('Grid.Col', {}, { block: root }) });
  // 先编号嵌套弹窗后填写矩阵来源链接，保留这一整棵子树的 UID。
  function number(n: Obj, path: string) {
    if (matrices && n['x-action'] === 'customize:popup' && n['x-uid']) return;
    n['x-uid'] = stableId(key, path);
    for (const [name, c] of entries(n)) number(c, path + '/' + name);
  }
  number(row, 'workspace');
  grid.properties = { workspace: row };
  const checks = await verify(api, schema);
  ensure(checks.valid, '业务页面配置错误 ' + checks.errors.slice(0, 8).join('，'));
  return { plan: { route, schema, block: root }, missing: ctx.missing };
}
