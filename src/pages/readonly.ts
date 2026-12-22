import { type Obj, ensure, ident } from '../config.js';
import { Api } from '../http.js';
import { blank, label, stableId } from '../factory.js';
import { Draft } from '../edit.js';
import { emptyBlock } from '../widgets.js';
import { configureTable } from '../configure.js';
import { enabled, omit } from '../policy.js';
import { child, columns, kids, uid, byId, field, verify } from '../tree.js';
import { attachDetails } from './details.js';

export async function readonlyPage(api: Api, m: Obj, input: Obj, plugins: string[]) {
  const {
    key,
    title,
    collection,
    view,
    pageSize = 100,
    columns: spec,
    filters,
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
  const d = new Draft(schema);
  if (exportTitle !== undefined) label(exportTitle);
  const withExport = !!exportTitle && enabled(plugins, 'action-export-pro');
  const template = emptyBlock('r-' + stableId(key, 'list'), collection, withExport);
  template.block['x-decorator-props'].params.pageSize = pageSize;
  template.block['x-component-props'].heightMode = 'fullHeight';
  d.insert(kids(d.root)[0], 'list', template.tab.properties.list);
  const block = uid(template.block),
    b = byId(d.root, block);
  await configureTable(api, d, { block }, { collection, columns: spec, filters, exportTitle, buttons });
  const cols = columns(child(b, 'HighPerformanceTable'));
  if (!cols.length) return { missing: d.missing };
  if (withExport) ensure(new Set(cols.map((c) => c.title)).size === cols.length, '导出列标题重复');
  if (detailsLink !== undefined && !attachDetails(cols, m, ident(detailsLink), label(title + '资料详情')))
    omit(d.missing, 'setting', '详情入口', detailsLink, '未找到对应列表列');
  const checks = await verify(api, d.root);
  ensure(checks.valid, '只读列表配置错误 ' + checks.errors.join('，'));
  return { plan: { route, schema: d.root, block: b }, missing: d.missing };
}
