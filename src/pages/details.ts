import { type Obj, ensure } from '../config.js';
import { defaultFormLayout, stableId } from '../template.cjs';
import { columnField, columnName, uid, field, walk } from '../tree.js';

const node = (type: string, props: Obj = {}, children?: Obj): Obj => ({
  type: 'void',
  'x-component': type,
  ...props,
  ...(children ? { properties: children } : {}),
});

export function detailHeading(title = '明细') {
  const divider = node('Divider', {
    'x-decorator': 'FormItem',
    'x-toolbar': 'FormItemSchemaToolbar',
    'x-settings': 'blockSettings:divider',
    'x-component-props': { children: title },
  });
  return node('Grid.Row', {}, { col: node('Grid.Col', {}, { divider }) });
}

function subtableProps() {
  return {
    'x-component-props': {
      mode: 'SubTableV2',
      multiple: true,
      nativeRender: false,
      customActionList: [],
    },
    'x-decorator-props': { showTitle: false },
  };
}

// 详情只使用本次列表的可见字段。编码链接不复制原页面中可能存在的编辑、删除、工作流等操作。
export function attachDetails(
  cols: Obj[],
  m: Obj,
  key: string,
  title: string,
  openMode: 'modal' | 'drawer' = 'modal',
  multiLabels = new Map<string, string>(),
) {
  const link = cols.find((c) => columnName(c) === key);
  if (!link) return false;
  const source = columnField(link);
  ensure(!field(m, key).target, '详情入口需要本表普通列');
  const ctx = { collection: m.name, dataSource: 'main' };
  source['x-component-props'] = {
    ...source['x-component-props'],
    openMode,
    openSize: openMode === 'drawer' ? 'large' : 'middle',
    enableLink: true,
    nativeRender: true,
  };
  source['x-action-context'] = ctx;
  source.properties = { view: currentPopup(cols, ctx, title, uid(source), multiLabels) };
  return true;
}

// 行操作以本行主键打开详情，关联列只用于展示，不把跳转目标改成关联单据。
export function currentRowView(cols: Obj[], collection: string, title: string, key: string) {
  const ctx = { collection, dataSource: 'main' };
  const popup = currentPopup(cols, ctx, title, key, new Map());
  delete popup['x-action'];
  return viewAction(key, ctx, '查看', popup);
}

function currentPopup(cols: Obj[], ctx: Obj, title: string, key: string, multiLabels: Map<string, string>) {
  const rows: Obj = {};
  const nested: Array<{ control: Obj; path: string; binding: string }> = [];
  // 普通字段先排版，一对多字段独立成组，共用一个标题。
  const simple = cols.filter((c) => !multiLabels.has(columnName(c)));
  const many = cols.filter((c) => multiLabels.has(columnName(c)));
  for (const [index, col] of [...simple, ...many].entries()) {
    const path = columnName(col);
    if (index === simple.length) rows.heading = detailHeading();
    const rowName = index < simple.length ? 'row' + Math.floor(index / 2) : 'line' + (index - simple.length);
    const row = (rows[rowName] ??= node('Grid.Row', {}, {}));
    const { fieldNames: names, dataPickerFormat } = columnField(col)['x-component-props'] ?? {};
    const control = {
      type: 'string',
      title: col.title,
      'x-component': 'CollectionField',
      'x-decorator': 'FormItem',
      'x-toolbar': 'FormItemSchemaToolbar',
      'x-settings': 'fieldSettings:FormItem',
      'x-read-pretty': true,
      'x-collection-field': columnField(col)['x-collection-field'],
      'x-component-props': {
        nativeRender: true,
        ...(dataPickerFormat?.showTime === true
          ? {
              showTime: true,
              dateFormat: dataPickerFormat.dateFormat,
              timeFormat: dataPickerFormat.timeFormat,
            }
          : {}),
        ...(names?.label && names.value ? { fieldNames: { label: names.label, value: names.value } } : {}),
      },
    };
    const binding = multiLabels.get(path);
    if (binding) nested.push({ control, path: names.label, binding });
    row.properties['col' + index] = node('Grid.Col', {}, { [path]: control });
  }
  const popup = detailPopup(ctx, title, rows);
  popup['x-action'] = 'view';
  walk(popup).forEach((n, i) => (n['x-uid'] = stableId(key, 'detail-' + i)));
  // 1.7 的详情标签不解析多层标题路径。只读子表按明细逐行解析，子节点独立编号。
  for (const { control, path, binding } of nested) {
    Object.assign(control, subtableProps());
    const table = detailTable([{ path, binding, title: control.title, width: 180 }]);
    walk(table).forEach((n, i) => (n['x-uid'] = stableId(uid(control), 'nested-' + i)));
    control.properties = { table };
  }
  return popup;
}

export function detailTable(columns: Obj[]) {
  const cells = Object.fromEntries(
    columns.map(({ path: fieldName, title, width, binding }, i) => [
      'column_' + i,
      node(
        'TableV2.Column',
        {
          title,
          'x-decorator': 'TableV2.Column.Decorator',
          'x-component-props': { width },
          'x-toolbar': 'TableColumnSchemaToolbar',
          'x-settings': 'fieldSettings:TableColumn',
        },
        {
          [fieldName]: node('CollectionField', {
            type: 'string',
            'x-collection-field': binding,
            'x-read-pretty': true,
            'x-decorator': 'FormItem',
            'x-decorator-props': { labelStyle: { display: 'none' } },
            'x-component-props': { ellipsis: true },
          }),
        },
      ),
    ]),
  );
  return node(
    'AssociationField.SubTableV2',
    { 'x-initializer': 'table:configureColumns', 'x-initializer-props': { action: false } },
    cells,
  );
}

// 当前行的关联明细用只读子表展示，关联键交由主表元数据解析。
export function relatedAction(key: string, collection: string, path: string, title: string, columns: Obj[]) {
  const ctx = { collection, dataSource: 'main' };
  const field = node(
    'CollectionField',
    {
      type: 'string',
      title,
      'x-decorator': 'FormItem',
      'x-read-pretty': true,
      'x-collection-field': collection + '.' + path,
      'x-toolbar': 'FormItemSchemaToolbar',
      'x-settings': 'fieldSettings:FormItem',
      ...subtableProps(),
    },
    {
      table: detailTable(columns),
    },
  );
  const rows = {
    heading: detailHeading(),
    row: node('Grid.Row', {}, { col: node('Grid.Col', {}, { [path]: field }) }),
  };
  return viewAction(key, ctx, title, detailPopup(ctx, title, rows));
}

export function viewAction(key: string, ctx: Obj, title: string, popup: Obj) {
  const action = node(
    'Action.Link',
    {
      title,
      'x-action': 'view',
      'x-toolbar': 'ActionSchemaToolbar',
      'x-settings': 'actionSettings:view',
      'x-component-props': { openMode: 'drawer', openSize: 'large' },
      'x-action-context': ctx,
      'x-decorator': 'ACLActionProvider',
      'x-designer-props': { linkageAction: true },
    },
    { drawer: popup },
  );
  walk(action).forEach((n, i) => (n['x-uid'] = stableId(key, i ? 'related-' + i : 'action')));
  return action;
}
// 1.7「详情 → 当前记录」的只读字段网格后还包含独立的操作配置区。
export function currentDetailActions() {
  return node('ActionBar', {
    'x-initializer': 'details:configureActions',
    'x-component-props': { layout: 'one-column' },
  });
}

function detailPopup(ctx: Obj, title: string, rows: Obj) {
  const details = node(
    'Details',
    { 'x-read-pretty': true, 'x-use-component-props': 'useDetailsProps' },
    {
      grid: node('Grid', { 'x-initializer': 'details:configureFields' }, rows),
      actions: currentDetailActions(),
    },
  );
  const provider = node(
    'CardItem',
    {
      'x-decorator': 'DetailsBlockProvider',
      'x-decorator-props': { ...ctx, action: 'get', readPretty: true },
      'x-use-decorator-props': 'useDetailsDecoratorProps',
      'x-toolbar': 'BlockSchemaToolbar',
      'x-settings': 'blockSettings:details',
      'x-acl-action': ctx.collection + ':get',
      'x-component-props': { ...defaultFormLayout },
    },
    { details },
  );
  const grid = node(
    'Grid',
    { 'x-initializer': 'popup:common:addBlock' },
    {
      row: node('Grid.Row', {}, { col: node('Grid.Col', {}, { provider }) }),
    },
  );
  const tabs = node(
    'Tabs',
    { 'x-initializer': 'popup:addTab' },
    {
      details: node('Tabs.TabPane', { title, 'x-designer': 'Tabs.Designer' }, { grid }),
    },
  );
  const popup = node(
    'Action.Container',
    { title, 'x-action': 'view', 'x-component-props': { className: 'nb-action-popup' } },
    { tabs },
  );
  return popup;
}
