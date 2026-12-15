import { type Opt, type Obj, ensure, readJson, stable } from './config.js';
import { Api } from './http.js';
import {
  brief,
  inspect,
  verify,
  loadPage,
  summaryField,
  field,
  tables,
  modelName,
  uid,
  tableDefaults,
} from './tree.js';
import { createPage, metadata } from './create.js';
import { Draft, commit, restore } from './edit.js';
import { modify } from './widgets.js';
import { preparePage } from './factory.js';
import { configureTable } from './configure.js';

function comparison(schema: Obj, name: string) {
  const details = inspect(schema);
  return tables(schema)
    .filter((n) => modelName(n) === name)
    .map((n) => {
      const t = details.tables.find((x) => x.uid === uid(n))!;
      return {
        columns: t.columns.map(({ uid, ...c }) => c),
        filters: t.filters.map((s) => s.fields),
        pageSize: n['x-decorator-props']?.params?.pageSize,
        sort: n['x-decorator-props']?.params?.sort,
        actions: Object.fromEntries(
          t.actions
            .filter((a) => ['create', 'update', 'importXlsx', 'export', ...tableDefaults].includes(a.type))
            .map(({ uid, title, type, ...settings }) => [type, settings]),
        ),
      };
    });
}
export async function run(api: Api, cmd: string, o: Opt) {
  if (cmd === 'collection inspect') {
    const m = await api.collection(o.name);
    return { name: m.name, title: m.title, fields: m.fields.map(summaryField) };
  }
  if (cmd === 'field inspect') return summaryField(field(await api.collection(o.collection), o.field));
  if (cmd === 'page list') {
    ensure(/^\d+$/.test(o.parent), '请输入父菜单 ID');
    const routes = await api.routes({ parentId: o.parent });
    return { routes: routes.map(brief), possiblyTruncated: routes.length === 100 };
  }
  if (cmd === 'page create' || cmd === 'page build') return createPage(api, cmd, o);
  if (cmd.startsWith('field ') || cmd.startsWith('collection ')) return metadata(api, cmd, o);
  const read = cmd === 'page inspect' || cmd === 'page verify';
  const page = await loadPage(api, o.page, !read);
  if (read) {
    const summary = { route: brief(page.route), ...inspect(page.schema) };
    if (cmd === 'page inspect') return summary;
    const checks = await verify(api, page.schema);
    const tabRoutes: Obj[] = page.route.children?.filter((r: Obj) => r.type === 'tabs') || [];
    if (
      tabRoutes.length !== summary.tabs.length ||
      tabRoutes.some((r) => page.schema.properties?.[r.tabSchemaName]?.['x-uid'] !== r.schemaUid)
    )
      checks.errors.push('页签路由和页面配置不匹配');
    const differences: Obj[] = [];
    if (o.file) {
      const b = readJson(o.file),
        m = await api.collection(b.collection);
      const { plan, missing } = preparePage(m, b, await api.plugins());
      if (!plan) return { ...summary, ...checks, differences, missing, valid: false };
      const expected = comparison(plan.schema, m.name)[0];
      const actual = comparison(page.schema, m.name);
      if (actual.length !== 1) checks.errors.push('找不到唯一的目标表格 ' + m.name);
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
  const draft = new Draft(page.schema);
  if (cmd === 'page restore') restore(api, draft, o);
  else if (cmd === 'table configure') await configureTable(api, draft, o, readJson(o.file));
  else await modify(api, draft, cmd, o);
  return commit(api, page, draft, cmd, o);
}
