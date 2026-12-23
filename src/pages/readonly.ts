import { type Obj, ensure, ident } from '../config.js';
import { Api } from '../http.js';
import { blank, label, stableId } from '../factory.js';
import { Draft } from '../edit.js';
import { emptyBlock } from '../widgets.js';
import { configureTable } from '../configure.js';
import { enabled, omit, reportButtons } from '../policy.js';
import { child, columns, kids, uid, byId, field, verify, columnName, columnField } from '../tree.js';
import { attachDetails, currentRowView } from './details.js';
import { readonlyQuery } from './query.js';

export async function readonlyPage(api: Api, m: Obj, input: Obj, plugins: string[]) {
  const {
    key,
    title,
    collection,
    view,
    pageSize = 100,
    columns: spec,
    filters,
    dataScope,
    sort,
    rowView = false,
    detailsLink,
    exportTitle,
    buttons,
    ...extra
  } = input;
  ensure(
    view === 'readonly' && Object.keys(extra).length === 0,
    '只读列表不接受新增、编辑、导入或其他未知配置',
  );
  ensure(
    collection === m.name &&
      m.fields.filter((f: Obj) => f.primaryKey).length === 1 &&
      field(m, 'id').primaryKey &&
      (!m.filterTargetKey || [m.filterTargetKey].flat().join(',') === 'id'),
    '只支持以 id 定位的表',
  );
  ensure(Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 200, '每页条数应在 1 到 200 之间');
  const { route, schema } = blank(key, title);
  ensure(typeof rowView === 'boolean', 'rowView 应为布尔值');
  const d = new Draft(schema);
  if (exportTitle !== undefined) label(exportTitle);
  const withExport = !!exportTitle && enabled(plugins, 'action-export-pro');
  const template = emptyBlock('r-' + stableId(key, 'list'), collection, withExport);
  Object.assign(
    template.block['x-decorator-props'].params,
    { pageSize },
    await readonlyQuery(api, m, dataScope, sort),
  );
  template.block['x-component-props'].heightMode = 'fullHeight';
  d.insert(kids(d.root)[0], 'list', template.tab.properties.list);
  const block = uid(template.block),
    b = byId(d.root, block);
  ensure(Array.isArray(spec), '只读列表需要列配置');
  const timeFields = new Set<string>();
  const requested = spec.map(({ showTime, ...col }) => {
    ensure(showTime === undefined || typeof showTime === 'boolean', 'showTime 应为布尔值');
    if (showTime) timeFields.add(col.path);
    return col;
  });
  await configureTable(api, d, { block }, { collection, columns: requested, filters, exportTitle });
  const cols = columns(child(b, 'HighPerformanceTable'));
  // 仅处理成功解析的本表时间列，保留缺失字段的统一报告。
  for (const col of cols) {
    const path = columnName(col);
    if (!timeFields.has(path)) continue;
    ensure(
      !path.includes('.') &&
        ['createdAt', 'updatedAt', 'datetime', 'datetimeNoTz'].includes(field(m, path).interface),
      'showTime 需要本表日期时间字段',
    );
    columnField(col)['x-component-props'].dataPickerFormat = {
      picker: 'date',
      showTime: true,
      dateFormat: 'YYYY-MM-DD',
      timeFormat: 'HH:mm:ss',
    };
  }
  if (!cols.length) {
    reportButtons(d.missing, buttons);
    return { missing: d.missing };
  }
  if (withExport) ensure(new Set(cols.map((c) => c.title)).size === cols.length, '导出列标题重复');
  if (detailsLink !== undefined && !attachDetails(cols, m, ident(detailsLink), label(title + '资料详情')))
    omit(d.missing, 'setting', '详情入口', detailsLink, '未找到对应列表列');
  if (rowView) {
    const row = template.actionColumn;
    row.title = '操作';
    child(row, 'Space').properties = {
      view: currentRowView(cols, m.name, label(title + '详情'), stableId(block, 'row-view')),
    };
    d.insert(child(b, 'HighPerformanceTable'), 'rowActions', row);
  }
  reportButtons(d.missing, buttons, b);
  const checks = await verify(api, d.root);
  ensure(checks.valid, '只读列表配置错误 ' + checks.errors.join('，'));
  return { plan: { route, schema: d.root, block: b }, missing: d.missing };
}
