import { type Opt, type Obj, readJson, stable } from '../config.js';
import type { Api } from '../http.js';
import {
  brief,
  inspect,
  formLayouts,
  verify,
  tables,
  modelName,
  uid,
  tableDefaults,
  actionType,
  walk,
  deco,
  kids,
} from '../tree.js';
import { pageLog } from './changelog.js';
import { pagePlan } from '../create.js';
import { preparePage } from '../factory.js';

function comparison(schema: Obj, name: string) {
  const details = inspect(schema);
  return tables(schema)
    .filter((n) => modelName(n) === name)
    .map((n) => {
      const t = details.tables.find((x) => x.uid === uid(n))!;
      return {
        columns: t.columns.map(({ uid, ...c }) => c),
        filters: t.filters.map((s) => s.fields),
        formLayouts: formLayouts(n).map(({ uid, ...form }) => form),
        pageSize: n['x-decorator-props']?.params?.pageSize,
        sort: n['x-decorator-props']?.params?.sort,
        dataScope: n['x-decorator-props']?.params?.filter,
        actions: Object.fromEntries(
          t.actions
            .filter((a) =>
              ['create', 'update', 'view', 'destroy', 'importXlsx', 'export', ...tableDefaults].includes(
                a.type,
              ),
            )
            .map(({ uid, title, type, ...settings }) => [type, settings]),
        ),
      };
    });
}

export async function readPage(api: Api, page: { route: Obj; schema: Obj }, cmd: string, o: Opt) {
  const log = pageLog(page.schema);
  const summary = {
    route: brief(page.route),
    ...inspect(page.schema),
    changeLog: log
      ? { uid: uid(log.block), hidden: log.hidden, last: kids(log.grid).at(-1) === log.row }
      : null,
  };
  if (cmd === 'page inspect') return summary;
  const checks = await verify(api, page.schema);
  if (summary.changeLog && (!summary.changeLog.hidden || !summary.changeLog.last))
    checks.errors.push('页面修改记录需要隐藏并放在页签底部');
  const tabRoutes: Obj[] = page.route.children?.filter((r: Obj) => r.type === 'tabs') || [];
  if (
    tabRoutes.length !== summary.tabs.length ||
    tabRoutes.some((r) => page.schema.properties?.[r.tabSchemaName]?.['x-uid'] !== r.schemaUid)
  )
    checks.errors.push('页签路由和页面配置不匹配');
  const differences: Obj[] = [];
  if (o.file) {
    const b = readJson(o.file);
    const name = b.collection;
    const { plan, missing } =
      b.view === 'readonly'
        ? await pagePlan(api, b)
        : preparePage(await api.collection(name), b, await api.plugins());
    if (!plan) return { ...summary, ...checks, differences, missing, valid: false };
    const expected = comparison(plan.schema, name)[0];
    const actual = comparison(page.schema, name);
    if (b.view === 'readonly') {
      for (const node of walk(page.schema)) {
        const action = actionType(node);
        if (action && ![...tableDefaults, 'export', 'view'].includes(action))
          checks.errors.push('只读页面存在额外操作 ' + uid(node));
        if (deco(node) === 'FormBlockProvider') checks.errors.push('只读页面存在可编辑表单 ' + uid(node));
        if (
          deco(node) === 'DetailsBlockProvider' &&
          (modelName(node) !== name ||
            node['x-decorator-props']?.action !== 'get' ||
            node['x-decorator-props']?.readPretty !== true)
        )
          checks.errors.push('详情区块的表绑定或只读设置异常 ' + uid(node));
      }
    }
    if (actual.length !== 1) checks.errors.push('找不到唯一的目标表格 ' + name);
    else
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        if (stable(expected[key]) !== stable(actual[0][key]))
          differences.push({ key, expected: expected[key], actual: actual[0][key] });
      }
    return {
      ...summary,
      ...checks,
      differences,
      missing,
      valid: !checks.errors.length && !differences.length,
    };
  }
  return { ...summary, ...checks, differences, valid: !checks.errors.length && !differences.length };
}
