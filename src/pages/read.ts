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
  entries,
  pageReader,
  revision,
  one,
  component,
  guardParent,
} from '../tree.js';
import { pageLog } from './changelog.js';
import { explainLayout } from './explain.js';
import { pagePlan } from '../create.js';
import { preparePage } from '../factory.js';
import { stableId } from '../template.cjs';
import { pageBackup } from '../edit.js';
import { diagnoseChanges } from './compare.js';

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
  if (o.root || o.backup) guardParent(api.target, page.route.parentId);
  const log = pageLog(page.schema);
  const summary = {
    route: brief(page.route),
    ...inspect(page.schema),
    changeLog: log
      ? { uid: uid(log.block), hidden: log.hidden, last: kids(log.grid).at(-1) === log.row }
      : null,
  };
  if (cmd === 'page inspect')
    return {
      ...summary,
      ...(o.structure ? { structure: structure(page.schema) } : {}),
      ...(o.explain ? explainLayout(page.schema, log?.block) : {}),
    };
  api = pageReader(api);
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
  if (o.backup) {
    const record = pageBackup(api, uid(page.schema), o);
    if (summary.fingerprint !== record.after)
      differences.push({
        key: 'backup',
        expected: record.after,
        actual: summary.fingerprint,
        ...diagnoseChanges(record.steps, page.schema),
      });
    return { ...summary, ...checks, differences, valid: !checks.errors.length && !differences.length };
  }
  if (o.file) {
    const b = readJson(o.file);
    const name = b.collection;
    if (b.view === 'workspace') {
      const tab = one(
        kids(page.schema).filter((n) => component(n) === 'Grid' && (!o.tab || uid(n) === o.tab)),
        '目标页签',
      );
      const key = uid(page.schema) === stableId(b.key, 'page') ? b.key : 'p-' + stableId(uid(tab), b.key);
      const { plan, missing } = await pagePlan(api, { ...b, key }, page.route.schemaUid);
      if (!plan) return { ...summary, ...checks, differences, missing, valid: false };
      const expected = kids(one(kids(plan.schema), '蓝图页签')).map(revision);
      const actual = kids(tab)
        .filter((n) => n !== log?.row)
        .map(revision);
      if (stable(expected) !== stable(actual))
        differences.push({
          key: 'workspace',
          expected,
          actual,
          ...diagnoseChanges(
            kids(one(kids(plan.schema), '蓝图页签')).map((data) => ({ kind: 'insert', id: uid(data), data })),
            page.schema,
          ),
        });
      return {
        ...summary,
        ...checks,
        differences,
        missing,
        valid: !checks.errors.length && !differences.length,
      };
    }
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

// 只保留搭建时可用的组件和关系设置，不复制 URL、脚本、请求头、Markdown 或固定筛选值。
export function structure(node: Obj) {
  const result: Obj[] = [];
  const variable = (value: unknown) => typeof value === 'string' && /^\{\{\s*\$[\w.]+\s*\}\}$/.test(value);
  const pick = (obj: Obj, names: string) => {
    const out: Obj = {};
    for (const k of names.split(' '))
      if (Object.hasOwn(obj ?? {}, k)) {
        const value = obj[k];
        if (k === 'sourceId' || k === 'filterByTk') {
          out[k] = variable(value) ? value : '…';
          continue;
        }
        if (
          typeof value === 'string' &&
          !variable(value) &&
          (/\{\{|:\/\//.test(value) || ['x-disabled', 'disabled', 'required'].includes(k))
        )
          continue;
        if (
          typeof value === 'boolean' ||
          typeof value === 'number' ||
          (typeof value === 'string' && value.length < 180 && !/[<>\r\n]/.test(value))
        )
          out[k] = value;
      }
    return out;
  };
  function visit(n: Obj, key: string, parent?: string) {
    const dp = n['x-decorator-props'],
      cp = n['x-component-props'];
    const props = (v: Obj): any => {
      if (!v || typeof v !== 'object') return undefined;
      const selected = pick(
        v,
        'collection dataSource dataSourceKey resource association sourceId action readPretty showTitle mode size drawerWidth openMode openSize enableLink component useProps layout labelWidth labelAlign labelWrap colon fieldName titleField labelField valueField width fixed disabled allowAddNew allowSelect multiple allowCreate addNew allowAdd allowDelete allowEdit showIndex pageSize pagination align type danger icon linkageRulesMode',
      );
      if (v.fieldNames) selected.fieldNames = pick(v.fieldNames, 'label value');
      if (v.params) {
        selected.params = pick(v.params, 'pageSize filterByTk');
        const scope = (item: any): any =>
          Array.isArray(item)
            ? item.map(scope)
            : item && typeof item === 'object'
              ? Object.fromEntries(Object.entries(item).map(([k, child]) => [k, scope(child)]))
              : variable(item)
                ? item
                : '…';
        if (v.params.filter) selected.params.filter = scope(v.params.filter);
      }
      return Object.keys(selected).length ? selected : undefined;
    };
    result.push({
      key,
      parent,
      ...pick(
        n,
        'x-uid type title x-component x-decorator x-settings x-initializer x-use-component-props x-use-decorator-props x-collection-field x-read-pretty x-disabled x-action x-action-column x-acl-action x-async x-app-version x-pattern x-display x-toolbar x-use-props x-designer required',
      ),
      'x-decorator-props': props(dp),
      'x-component-props': props(cp),
      ...(variable(n.default) ? { default: n.default } : {}),
    });
    for (const [name, c] of entries(n)) visit(c, name, uid(n));
  }
  visit(node, '');
  return result;
}
