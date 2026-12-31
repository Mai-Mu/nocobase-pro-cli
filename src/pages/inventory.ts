import { type Obj, type Opt, ensure, ident } from '../config.js';
import { type Api, ApiError } from '../http.js';
import { brief, component, deco, field, kids, modelName, pageReader, uid } from '../tree.js';

async function groupId(api: Api, title: string) {
  const rows = await api.routes({ type: 'group', title });
  ensure(Array.isArray(rows) && rows.length < 100, '分组查询不完整，请指定 --parent');
  const matches = rows.filter((r) => r.type === 'group' && r.title === title);
  ensure(matches.length, '没有找到同名菜单分组，请核对标题或指定 --parent');
  ensure(
    matches.length === 1,
    '同名分组有多个，请用 --parent 指定 ID。候选 ' +
      matches
        .map((r) => String(r.id))
        .filter((id) => /^\d+$/.test(id))
        .join('、'),
  );
  return String(matches[0].id);
}

function problem(error: unknown, fallback: string) {
  // 服务端错误信息可能含响应内容。这里只报告阶段和 HTTP 状态。
  if (!(error instanceof ApiError)) return fallback;
  return error.status ? fallback + '（HTTP ' + error.status + '）' : fallback + '（网络异常）';
}

const layout = new Set(['Page', 'Grid', 'Grid.Row', 'Grid.Col', 'Markdown.Void', 'Markdown']);

async function scanPage(api: Api, route: Obj) {
  const header = brief(route);
  if (route.type !== 'page') return { ...header, status: 'skipped' };
  if (!route.schemaUid) return { ...header, status: 'unreadable', reason: '路由缺少页面 UID' };

  const tables: { uid: string; collection: string; nested: boolean }[] = [];
  const bindings = new Map<string, number>();
  const issues = new Set<string>();
  let empty = true;
  function visit(n: Obj, nested = false, source = 'main') {
    const kind = component(n);
    const provider = deco(n);
    const dataSource = n['x-decorator-props']?.dataSource ?? source;
    if (!layout.has(kind) || (provider && provider !== 'CardItem') || n['x-collection-field']) empty = false;
    const children = kids(n);
    const table = provider === 'PerformanceTableProvider' || provider === 'TableBlockProvider';
    const detail =
      kind === 'CollectionField' &&
      (n['x-component-props']?.mode === 'SubTableV2' ||
        children.some((c) => component(c) === 'AssociationField.SubTableV2'));
    if ((table || detail) && dataSource !== 'main') issues.add('含非主数据源的表格或明细，已跳过');
    else if (table) {
      try {
        tables.push({ uid: uid(n), collection: ident(modelName(n)), nested });
      } catch {
        issues.add('表格缺少有效区块 UID 或表名');
      }
    } else if (detail) {
      const binding = n['x-collection-field'];
      if (typeof binding === 'string' && /^[\w-]+\.[\w-]+$/.test(binding))
        bindings.set(binding, (bindings.get(binding) ?? 0) + 1);
      else issues.add('明细的关联绑定缺失或格式异常');
    }
    for (const c of children) visit(c, nested || table, dataSource);
  }

  try {
    const schema = await api.schema(route.schemaUid);
    ensure(component(schema) === 'Page', '页面配置异常');
    visit(schema);
  } catch (error) {
    return { ...header, status: 'unreadable', reason: problem(error, '未能读取有效页面配置') };
  }

  const details: { binding: string; count: number; target?: string; reason?: string }[] = [];
  for (const [binding, count] of bindings) {
    const [owner, key] = binding.split('.');
    try {
      const relation = field(await api.collection(ident(owner)), key);
      ensure(['hasMany', 'belongsToMany'].includes(relation.type), '需要多值关联');
      details.push({ binding, count, target: ident(relation.target) });
    } catch (error) {
      details.push({ binding, count, reason: problem(error, '无法解析明细关联') });
    }
  }
  const status =
    issues.size || details.some((d) => d.reason)
      ? 'partial'
      : tables.length || details.length
        ? 'configured'
        : empty
          ? 'empty'
          : 'other';
  return { ...header, status, tables, details, ...(issues.size && { issues: [...issues] }) };
}

export async function listPages(api: Api, o: Opt) {
  const parentId = o.group ? await groupId(api, o.group) : o.parent;
  ensure(/^\d+$/.test(parentId), '请输入父菜单 ID');
  const rows = await api.routes({ parentId });
  ensure(Array.isArray(rows), '路由清单格式异常');
  const possiblyTruncated = rows.length >= 100;
  if (!o['with-tables']) return { routes: rows.map(brief), possiblyTruncated };

  const reader = pageReader(api);
  const routes: Awaited<ReturnType<typeof scanPage>>[] = [];
  // 保持服务端路由顺序，同时至多读取四个页面。复用本次盘点的关联定义。
  for (let i = 0; i < rows.length; i += 4) {
    const batch = rows.slice(i, i + 4);
    routes.push(...(await Promise.all(batch.map((r) => scanPage(reader, r)))));
  }
  const count = (status: string) => routes.filter((r) => r.status === status).length;
  const tables = routes.flatMap((r) => ('tables' in r ? r.tables : []));
  const collections = [...new Set(tables.map((t) => t.collection))];
  const detailCollections = [
    ...new Set(
      routes.flatMap((r) => ('details' in r ? r.details : []).flatMap((d) => (d.target ? [d.target] : []))),
    ),
  ];
  const uniqueCollections = [...new Set([...collections, ...detailCollections])];
  const summary = {
    pages: routes.length - count('skipped'),
    configured: count('configured'),
    empty: count('empty'),
    other: count('other'),
    partial: count('partial'),
    unreadable: count('unreadable'),
    skipped: count('skipped'),
    tableBlocks: tables.length,
    collections,
    detailCollections,
    uniqueCollections,
    uniqueCount: uniqueCollections.length,
    complete: !possiblyTruncated && !count('unreadable') && !count('partial') && !count('other'),
  };
  return { parentId, routes, possiblyTruncated, summary };
}
