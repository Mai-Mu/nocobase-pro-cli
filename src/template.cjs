// 仅构造 1.7 的页面配置。此文件不读取服务器地址、账号或 .env，不会写入远端。
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

// 1.7 的区块布局由表单或详情外层 CardItem 保存，与网格每行列数相互独立。
const defaultFormLayout = Object.freeze({
  layout: 'horizontal',
  labelAlign: 'right',
  labelWidth: 120,
  labelWrap: true,
  colon: true,
});

/** 按蓝图的逻辑路径产生稳定标识，改列宽或列序时保留个人列配置的关联。 */
function stableId(key, path) {
  const digest = createHash('sha256')
    .update(key + '|' + path)
    .digest('hex');
  return BigInt('0x' + digest)
    .toString(36)
    .slice(-11);
}

/** 检查主库单表蓝图。由上层校验字段元数据，未识别的字段、操作符不能悄悄略过。 */
function validate(b, partial) {
  const allowKeys = (obj, keys) => {
    assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj));
    for (const k of Object.keys(obj)) assert.ok(keys.includes(k), '蓝图不支持 ' + k);
  };
  allowKeys(b, [
    'key',
    'title',
    'collection',
    'dataSource',
    'rowKey',
    'pageSize',
    'columns',
    'filters',
    'create',
    'edit',
    'import',
    'export',
  ]);
  assert.match(b.key, /^[a-z][a-z0-9_-]{2,64}$/);
  assert.match(b.collection, /^[a-zA-Z][a-zA-Z0-9_]*$/);
  assert.equal(b.rowKey, 'id');
  assert.equal(b.dataSource, 'main');
  assert.ok(Number.isInteger(b.pageSize) && b.pageSize > 0 && b.pageSize <= 200);
  const validLabel = (t) => typeof t === 'string' && t.trim() && !t.includes('{{') && !t.includes('}}');
  assert.ok(validLabel(b.title));
  const columns = new Map();
  assert.ok(Array.isArray(b.columns) && b.columns.length);
  assert.ok(b.filters && typeof b.filters === 'object' && !Array.isArray(b.filters));
  const titles = new Set();
  for (const col of b.columns) {
    allowKeys(col, ['field', 'title', 'width', 'required', 'options']);
    assert.ok(col.required === undefined || typeof col.required === 'boolean');
    if (!partial) assert.ok(!titles.has(col.title), '相同的 Excel 列名 ' + col.title);
    titles.add(col.title);
    assert.match(col.field, /^[A-Za-z][A-Za-z0-9_]*$/);
    assert.ok(
      !Object.hasOwn(Object.prototype, col.field) && !columns.has(col.field) && validLabel(col.title),
      '重复字段或标题无效',
    );
    assert.ok(Number.isFinite(col.width) && col.width >= 60 && col.width <= 800);
    if (col.options !== undefined) {
      assert.ok(col.options && typeof col.options === 'object' && !Array.isArray(col.options));
      const labels = Object.values(col.options);
      assert.ok(labels.length && labels.every(validLabel) && new Set(labels).size === labels.length);
      assert.ok(Object.keys(col.options).every(validLabel));
    }
    columns.set(col.field, col);
  }
  for (const group of [Object.keys(b.filters), b.create, b.edit, b.import, b.export]) {
    assert.ok(Array.isArray(group) && group.length && new Set(group).size === group.length);
    for (const key of group) assert.ok(columns.has(key), '字段未声明 ' + key);
  }
  for (const c of columns.values())
    if (!partial && c.required)
      assert.ok(b.create.includes(c.field) && b.import.includes(c.field), '必填字段未覆盖 ' + c.field);
  for (const [name, op] of Object.entries(b.filters))
    assert.ok(op === '$eq' || (op === '$includes' && !columns.get(name).options), '仅支持等于及文本包含');
  return columns;
}

/** 输出桌面路由和整页 Schema。partial 为内部零件模板，额外提供按需取用的独立筛选区。 */
function compile(b, partial = false) {
  const defs = validate(b, partial);
  const uid = (key) => stableId(b.key, key);
  const { collection, dataSource, rowKey } = b;
  const ctx = { collection, dataSource };
  const tableUid = uid('tableBlock');
  const node = (component, extra = {}, properties) => ({
    type: 'void',
    'x-component': component,
    ...extra,
    ...(properties ? { properties } : {}),
  });
  const gridRow = (children) =>
    node(
      'Grid.Row',
      {},
      Object.fromEntries(
        Object.entries(children).map(([name, child]) => [
          'col_' + name,
          node('Grid.Col', {}, { [name]: child }),
        ]),
      ),
    );
  const grid = (initializer, rows) => node('Grid', { 'x-initializer': initializer }, rows);
  const entry = (field) => ({ dataIndex: [field], title: defs.get(field).title });
  const searchColumns = Object.keys(b.filters).map((f) => ({
    ...entry(f),
    isEnter: true,
    clearValueOnEnter: false,
  }));
  const toolbar = { 'x-toolbar': 'ActionSchemaToolbar' };
  const action = (title, hook, props = {}) =>
    node('Action', { title, 'x-use-component-props': hook, ...props });
  const primary = { 'x-action': 'submit', 'x-component-props': { type: 'primary', htmlType: 'submit' } };
  const fields = (keys, isSearch) =>
    Object.fromEntries(
      keys.map((key) => [
        key,
        node('CollectionField', {
          type: 'string',
          required: !isSearch && !!defs.get(key).required,
          'x-collection-field': collection + '.' + key,
          'x-decorator': 'FormItem',
          'x-component-props': {},
          'x-toolbar': 'FormItemSchemaToolbar',
          'x-settings': isSearch ? 'fieldSettings:FilterFormItem' : 'fieldSettings:FormItem',
          ...(isSearch
            ? { 'x-use-decorator-props': 'useFormItemProps', 'x-filter-operator': b.filters[key] }
            : {}),
        }),
      ]),
    );
  const search = node(
    'CardItem',
    {
      'x-decorator': 'FilterFormBlockProvider',
      'x-use-decorator-props': 'useFilterFormBlockDecoratorProps',
      'x-decorator-props': ctx,
      'x-settings': 'blockSettings:filterForm',
      'x-toolbar': 'BlockSchemaToolbar',
      'x-filter-targets': [{ uid: tableUid }],
    },
    {
      filterForm: node(
        'FormV2',
        { 'x-use-component-props': 'useFilterFormBlockProps' },
        {
          grid: grid('filterForm:configureFields', {
            conditions: gridRow(fields(Object.keys(b.filters), true)),
          }),
          actions: node(
            'ActionBar',
            {
              'x-initializer': 'filterForm:configureActions',
              'x-component-props': { layout: 'one-column', style: { float: 'right', overflow: 'hidden' } },
            },
            {
              search: action('{{ t("Filter") }}', 'useFilterBlockActionProps', {
                ...primary,
                'x-designer': 'Action.Designer',
                'x-action-settings': {},
              }),
              reset: action('{{ t("Reset") }}', 'useResetBlockActionProps', {
                'x-designer': 'Action.Designer',
                'x-action-settings': {},
              }),
            },
          ),
        },
      ),
    },
  );
  /** 新建和行内编辑分别走 1.7 的表单 Provider 和提交 Hook。 */
  function popup(mode) {
    const adding = mode === 'create';
    const act = adding ? 'create' : 'update';
    const prefix = adding ? 'Create' : 'Edit';
    const init = adding ? 'popup:addNew:addBlock' : 'popup:common:addBlock';
    const body = fields(b[mode], false);
    const rows = Object.fromEntries(
      Object.keys(body).map((key) => ['row_' + key, gridRow({ [key]: body[key] })]),
    );
    const form = node(
      'CardItem',
      {
        'x-decorator': 'FormBlockProvider',
        'x-component-props': { ...defaultFormLayout },
        'x-use-decorator-props': 'use' + prefix + 'FormBlockDecoratorProps',
        'x-decorator-props': { ...ctx, ...(!adding ? { action: 'get' } : {}) },
        'x-acl-action': collection + ':' + act,
        'x-acl-action-props': { skipScopeCheck: adding },
        'x-toolbar': 'BlockSchemaToolbar',
        'x-settings': adding ? 'blockSettings:createForm' : 'blockSettings:editForm',
        ...(!adding ? { 'x-is-current': true } : {}),
      },
      {
        form: node(
          'FormV2',
          { 'x-use-component-props': 'use' + prefix + 'FormBlockProps' },
          {
            grid: grid('form:configureFields', rows),
            buttons: node(
              'ActionBar',
              {
                'x-initializer': (adding ? 'create' : 'edit') + 'Form:configureActions',
                'x-component-props': { layout: 'one-column' },
              },
              {
                submit: action(
                  '{{ t("Submit") }}',
                  adding ? 'useCreateActionProps' : 'useUpdateActionProps',
                  {
                    ...primary,
                    ...toolbar,
                    'x-settings': 'actionSettings:' + act + 'Submit',
                  },
                ),
              },
            ),
          },
        ),
      },
    );
    const title = adding ? '{{ t("Add new") }}' : '{{ t("Edit") }}';
    return node(
      adding ? 'Action' : 'Action.Link',
      {
        ...toolbar,
        title,
        'x-action': act,
        'x-acl-action': act,
        'x-decorator': 'ACLActionProvider',
        'x-action-context': ctx,
        'x-settings': adding ? 'actionSettings:addNew' : 'actionSettings:edit',
        ...(adding
          ? { 'x-align': 'right', 'x-acl-action-props': { skipScopeCheck: true } }
          : { 'x-designer-props': { linkageAction: true } }),
        'x-component-props': {
          openMode: 'drawer',
          ...(adding
            ? { type: 'primary', component: 'CreateRecordAction', icon: 'PlusOutlined' }
            : { icon: 'EditOutlined' }),
        },
      },
      {
        drawer: node(
          'Action.Container',
          {
            title: adding ? '{{ t("Add record") }}' : '{{ t("Edit record") }}',
            'x-component-props': { className: 'nb-action-popup' },
          },
          {
            tabs: node(
              'Tabs',
              {
                'x-initializer': 'popup:addTab',
                ...(adding ? { 'x-initializer-props': { gridInitializer: init } } : {}),
              },
              {
                tab1: node(
                  'Tabs.TabPane',
                  { title, 'x-designer': 'Tabs.Designer' },
                  { grid: grid(init, { row: gridRow({ formBlock: form }) }) },
                ),
              },
            ),
          },
        ),
      },
    );
  }
  const baseCol = { 'x-toolbar': 'TableColumnSchemaToolbar', 'x-settings': 'fieldSettings:TableColumn' };
  const columns = Object.fromEntries(
    b.columns.map((c) => [
      'column_' + c.field,
      node(
        'TableV2.Column',
        {
          ...baseCol,
          'x-decorator': 'TableV2.Column.Decorator',
          'x-component-props': { width: c.width },
        },
        {
          [c.field]: {
            'x-component': 'CollectionField',
            'x-collection-field': collection + '.' + c.field,
            'x-read-pretty': true,
            'x-component-props': { nativeRender: false },
            'x-decorator': null,
            'x-decorator-props': { labelStyle: { display: 'none' } },
          },
        },
      ),
    ]),
  );
  columns.rowActions = node(
    'TableV2.Column',
    {
      ...baseCol,
      title: '{{ t("Actions") }}',
      'x-action-column': 'actions',
      'x-decorator': 'TableV2.Column.ActionBar',
      'x-initializer': 'performance:actionColumnInitializers',
      'x-toolbar-props': { initializer: 'performance:actionColumnInitializers' },
      'x-component-props': { width: 104, fixed: 'right' },
    },
    { space: node('Space', { 'x-component-props': { split: '|' } }, { edit: popup('edit') }) },
  );
  const actions = {
    filter: node('Filter.Action', {
      ...toolbar,
      'x-align': 'left',
      title: '{{ t("Filter") }}',
      'x-action': 'filter',
      'x-settings': 'actionSettings:filterV2',
      'x-use-component-props': 'useFilterActionProps',
      'x-component-props': { icon: 'FilterOutlined', configColumns: searchColumns },
    }),
    // 1.7 定制版的方案筛选依赖同一工具栏上的 filter。
    formulaBlock: node(
      'BlockItem',
      {
        ...toolbar,
        title: '方案筛选',
        'x-action': 'formulaBlock',
        'x-align': 'left',
        'x-settings': 'actionSettings:performanceConditionsBlock',
      },
      { block: { 'x-component': 'performanceBlock' } },
    ),
    refresh: node('Action', {
      ...toolbar,
      title: '{{ t("Refresh") }}',
      'x-action': 'refresh',
      'x-align': 'right',
      'x-settings': 'actionSettings:refresh',
      'x-use-component-props': 'useRefreshActionProps',
      'x-component-props': { icon: 'ReloadOutlined' },
    }),
    create: popup('create'),
    importFile: node('ImportAction', {
      ...toolbar,
      title: '{{ t("Import") }}',
      'x-align': 'right',
      'x-action': 'importXlsx',
      'x-settings': 'actionImportProSettings:importPro',
      'x-action-settings': {
        importMode: 'auto',
        importSettings: {
          explain: '',
          importColumns: b.import.map((f) => ({ ...entry(f), required: !!defs.get(f).required })),
        },
      },
    }),
    exportFile: node('ExportAttachmentAction', {
      ...toolbar,
      // 1.7 导出组件直接显示字段标题，不解析翻译表达式。
      title: '导出',
      'x-align': 'right',
      'x-decorator': 'ACLActionProvider',
      'x-acl-action': 'export',
      'x-acl-action-props': { skipScopeCheck: true },
      'x-settings': 'actionExportProSettings:ExportPro',
      'x-action-settings': {
        exportMode: 'auto',
        exportMain: false,
        exportTitle: b.title,
        exportSettings: b.export.map((f) => ({ ...entry(f), width: 20 })),
      },
    }),
    columnSettings: node(
      'BlockItem',
      {
        ...toolbar,
        title: '列设置',
        'x-action': 'columnSettings',
        'x-align': 'right',
        'x-settings': 'performanceActionSettings:columnBlock',
      },
      { block: { 'x-component': 'PerformanceColumnSetting' } },
    ),
    defaultColumnOrder: node(
      'BlockItem',
      {
        'x-action': 'defaultColumnOrder',
        'x-align': 'right',
        title: '{{t("Sort fields", { ns: "@orchisky/plugin-high-performance-table" })}}',
      },
      { block: { 'x-component': 'PerformanceDefaultColumnOrder' } },
    ),
  };
  const block = node(
    'CardItem',
    {
      'x-uid': tableUid,
      'x-component-props': { size: 'small', actionButtonGap: 6, configColumns: searchColumns },
      'x-acl-action': collection + ':list',
      'x-toolbar': 'BlockSchemaToolbar',
      'x-decorator': 'PerformanceTableProvider',
      'x-use-decorator-props': 'useTableBlockDecoratorProps',
      'x-decorator-props': {
        ...ctx,
        action: 'list',
        params: { pageSize: b.pageSize },
        rowKey,
        showIndex: true,
        selectionMode: 'multiple',
        dragSort: false,
      },
      'x-settings': 'blockSettings:highperformancetable',
      'x-filter-targets': [],
    },
    {
      actions: node(
        'ActionBar',
        {
          'x-initializer': 'performance:configureActionsInitializers',
          'x-component-props': { style: { marginBottom: 'var(--nb-spacing)' } },
        },
        actions,
      ),
      highperformancetable: node(
        'HighPerformanceTable',
        {
          'x-initializer': 'performance:configureColumnInitializers',
          'x-use-component-props': 'usePerformanceBlockProps',
          'x-component-props': { rowKey },
        },
        columns,
      ),
    },
  );
  const tabSchemaName = uid('tabName'),
    tabUid = uid('tab');
  const route = {
    type: 'page',
    title: b.title,
    schemaUid: uid('page'),
    menuSchemaUid: uid('menu'),
    enableTabs: false,
    children: [{ type: 'tabs', schemaUid: tabUid, tabSchemaName, hidden: true }],
  };
  const schema = node(
    'Page',
    { 'x-uid': route.schemaUid },
    {
      [tabSchemaName]: node(
        'Grid',
        { 'x-uid': tabUid, 'x-async': true, 'x-initializer': 'page:addBlock' },
        { ...(partial ? { filters: gridRow({ search }) } : {}), list: gridRow({ block }) },
      ),
    },
  );
  const seen = new Set([route.menuSchemaUid]);
  function stamp(s, key) {
    s['x-uid'] ??= uid(key);
    assert.ok(!seen.has(s['x-uid']), '重复 UID ' + key);
    seen.add(s['x-uid']);
    for (const [child, value] of Object.entries(s.properties || {})) stamp(value, key + '/' + child);
  }
  stamp(schema, 'page');
  return structuredClone({ route, schema });
}

module.exports = { compile, stableId, defaultFormLayout };
