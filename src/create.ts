import { type Obj, type Opt, ident, ensure, readJson, stable, sha } from './config.js';
import { Api } from './http.js';
import { guardModel, guardParent, field, revision, walk, uid, brief, inspect, summaryField } from './tree.js';
import { preparePage, blank, label, supported } from './factory.js';
import { enabled } from './policy.js';
import { Draft, expect, free, creationLog } from './edit.js';
import { recordChange, withoutLogText } from './pages/changelog.js';

export async function requirePlugins(api: Api, features: string[]) {
  const active = await api.plugins();
  for (const key of features) ensure(enabled(active, key), '实例未启用 ' + key);
  return active;
}
function allows(obj: Obj, names: string) {
  ensure(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => names.split(' ').includes(k)),
    '包含不支持的配置键',
  );
}
function fieldInput(f: Obj, system = false) {
  allows(
    f,
    'name type interface uiSchema trim allowNull precision scale length defaultValue unique' +
      (system ? ' primaryKey autoIncrement field' : ''),
  );
  ident(f.name);
  label(f.uiSchema?.title);
  allows(f.uiSchema, 'type title x-component required x-read-pretty x-component-props x-validator enum');
  const types: Obj = {
    input: 'string',
    select: 'string',
    integer: 'integer',
    decimal: 'decimal',
    textarea: 'text',
  };
  const special =
    system &&
    ((['createdAt', 'updatedAt'].includes(f.name) && f.interface === f.name && f.type === 'date') ||
      (f.name === 'id' &&
        f.primaryKey === true &&
        f.autoIncrement === true &&
        ['bigInt', 'integer'].includes(f.type)));
  ensure(
    special ||
      (supported(f) &&
        f.type === types[f.interface] &&
        !f.field &&
        !['createdAt', 'updatedAt', 'id'].includes(f.name)),
    '不支持的字段定义 ' + f.name,
  );
  if (f.interface === 'select')
    ensure(
      Array.isArray(f.uiSchema.enum) &&
        f.uiSchema.enum.length &&
        new Set(f.uiSchema.enum.map((v: Obj) => v.value)).size === f.uiSchema.enum.length,
      '单选需要有效的选项',
    );
  ensure(!JSON.stringify(f).includes('{{'), '不接受动态表达式');
}
function matches(actual: Obj, desired: Obj): boolean {
  return (
    !!actual &&
    Object.entries(desired).every(([key, v]) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? matches(actual[key], v)
        : stable(actual[key]) === stable(v),
    )
  );
}
async function lookup(api: Api, name: string) {
  const list = await api.request('collections:list', { filter: { name }, fields: ['name'], pageSize: 2 });
  ensure(
    Array.isArray(list) && list.length <= 1 && (!list.length || list[0].name === name),
    '无法确认表是否存在',
  );
  return list.length ? await api.collection(name) : null;
}
export async function metadata(api: Api, cmd: string, o: Opt) {
  ensure(['collection create', 'field add', 'field update'].includes(cmd), '不支持的表结构操作');
  ensure(cmd === 'field update' ? !o.file : !!o.file, '表结构命令和输入类型不匹配');
  const input = o.file ? readJson(o.file) : undefined;
  const create = cmd === 'collection create';
  const name = ident(create ? input.name : o.collection, '数据表名');
  guardModel(api.target, name);
  const target = create ? name : name + '.' + ident(cmd === 'field add' ? input?.name : o.field, '字段名');
  if (!o['dry-run'] || o['confirm-schema'] !== undefined)
    ensure(
      o['confirm-schema'] === target,
      '仅当用户明确要求时才能改表，--confirm-schema 必须精确匹配表名或表名.字段名',
    );
  if (create) {
    allows(input, 'name title template autoGenId titleField timestamps fields');
    label(input.title);
    ensure(
      input.template === 'general' &&
        input.autoGenId === false &&
        Array.isArray(input.fields) &&
        input.fields.some((f: Obj) => f.name === 'id' && f.primaryKey),
      '需要普通表与显式 id 主键',
    );
    const keys = new Set(input.fields.map((f: Obj) => f.name));
    ensure(keys.size === input.fields.length && keys.has(input.titleField), '字段重复或标题字段不存在');
    for (const f of input.fields) fieldInput(f, true);
  } else if (input) {
    fieldInput(input);
    ensure(input.allowNull !== false && !input.unique, '已有表仅支持新增可空、非唯一字段');
  } else label(o.title);
  const check = (m: Obj | null) => {
    if (create) {
      if (!m) return false;
      const { fields, ...rest } = input;
      ensure(
        matches(m, rest) && fields.every((f: Obj) => matches(field(m, f.name), f)),
        '同名表已存在且定义不同，已停止',
      );
      return true;
    }
    ensure(m, '数据表不存在');
    if (input) {
      const existing = m.fields.find((f: Obj) => f.name === input.name);
      if (!existing) return false;
      ensure(matches(existing, input), '同名字段定义冲突');
      return true;
    }
    const f = field(m, o.field);
    ensure(supported(f), '不修改系统字段');
    return f.uiSchema?.title === o.title;
  };
  const current = await lookup(api, name);
  const hash = (m: any) => sha(stable(m));
  const before = hash(current);
  expect(before, o);
  const ready = check(current);
  const info = {
    collection: name,
    before,
    changed: !ready,
    definition: create
      ? input.fields.map(summaryField)
      : input
        ? summaryField(input)
        : { field: o.field, old: field(current, o.field).uiSchema.title, title: o.title },
  };
  if (ready || o['dry-run']) return { ...info, status: ready ? 'unchanged' : 'preview' };
  ensure(before === hash(await lookup(api, name)), '表结构已变化，请重新预览');
  if (create) await api.request('collections:create', {}, input, o['confirm-schema']);
  else if (input) await api.request('collections/' + name + '/fields:create', {}, input, o['confirm-schema']);
  else
    await api.request(
      'collections/' + name + '/fields:update',
      { filterByTk: o.field },
      { uiSchema: { ...field(current, o.field).uiSchema, title: o.title } },
      o['confirm-schema'],
    );
  const saved = await api.collection(name);
  ensure(check(saved), '写入后结构不符，请先回读');
  return { ...info, status: 'verified', after: hash(saved) };
}
export async function pagePlan(api: Api, blueprint: Obj) {
  const m = await api.collection(blueprint.collection);
  const plugins = await requirePlugins(api, ['high-performance-table', 'block-table']);
  if (blueprint.view === 'readonly') {
    const { readonlyPage } = await import('./pages/readonly.js');
    return readonlyPage(api, m, blueprint, plugins);
  }
  return preparePage(m, blueprint, plugins);
}
export async function createPage(api: Api, cmd: string, o: Opt) {
  guardParent(api.target, o.parent);
  const parentId = Number(o.parent);
  ensure(Number.isSafeInteger(parentId), '父菜单 ID 超出范围');
  const parent = await api.routes({ id: parentId });
  ensure(
    parent.length === 1 && String(parent[0].id) === o.parent && parent[0].type === 'group',
    '父菜单不存在或不是分组',
  );
  const blueprint = cmd === 'page build' ? readJson(o.file) : undefined;
  if (blueprint) guardModel(api.target, blueprint.collection);
  const { plan, missing } = blueprint
    ? await pagePlan(api, blueprint)
    : { plan: blank(o.key, o.title), missing: [] };
  if (!plan) return { status: 'skipped', missing, changed: false };
  const route = { ...plan.route, parentId };
  const draft = new Draft(plan.schema);
  recordChange(draft, cmd, o.note);
  const schema = draft.root;
  const id = uid(schema);
  const after = revision(schema);
  const link = api.target.url + '/admin/' + id;
  const read = async (existing = false) => {
    const found = await api.routes({
      $or: [{ schemaUid: id }, { menuSchemaUid: route.menuSchemaUid }, { parentId, title: route.title }],
    });
    if (found.length === 0) return null;
    ensure(
      found.length === 1 &&
        found[0].schemaUid === id &&
        found[0].menuSchemaUid === route.menuSchemaUid &&
        String(found[0].parentId) === o.parent &&
        found[0].title === route.title &&
        found[0].type === 'page' &&
        found[0].children?.length === 1 &&
        found[0].children[0].schemaUid === route.children[0].schemaUid &&
        found[0].children[0].tabSchemaName === route.children[0].tabSchemaName,
      '同名页面或路由标识冲突，已停止',
    );
    const actual = await api.schema(id);
    ensure(
      revision(actual) === after ||
        (existing &&
          (revision(actual) === revision(plan.schema) || withoutLogText(actual) === withoutLogText(schema))),
      '已有页面配置不同，请使用增量命令保留手工配置',
    );
    return { route: found[0], actual };
  };
  const existing = await read(true),
    before = existing
      ? revision(existing.actual)
      : sha(stable([api.target.alias, parentId, id, route.title, after]));
  expect(before, o);
  const info = {
    page: id,
    link,
    title: route.title,
    parentId,
    before,
    after,
    changed: !existing,
    structure: inspect(schema),
    missing,
  };
  if (existing)
    return {
      ...info,
      after: before,
      structure: inspect(existing.actual),
      status: 'unchanged',
      route: brief(existing.route),
    };
  await free(api, [route.menuSchemaUid, ...walk(schema).map(uid)]);
  if (o['dry-run']) return { ...info, status: 'preview' };
  ensure(!(await read()), '目标页面状态已变化');
  const log = creationLog(api, id, { command: cmd, parentId, after, title: route.title });
  let phase = '路由提交';
  try {
    await api.request('desktopRoutes:create', {}, route);
    phase = '页面配置提交';
    log.save('schema-pending');
    await api.request('uiSchemas:insert', {}, schema);
    phase = '页面回读';
    log.save('verification-pending');
    const saved = await read();
    ensure(saved, '页面未找到');
    log.save('verified');
    return { ...info, status: 'verified', operation: log.operation, route: brief(saved.route) };
  } catch (e) {
    throw Error(
      phase +
        '未完成，记录 ' +
        log.operation +
        '。请先检查 ' +
        id +
        '，不自动删除或重建。' +
        (e as Error).message,
    );
  }
}
