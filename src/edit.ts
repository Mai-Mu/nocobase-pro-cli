import { join } from 'node:path';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { type Obj, type Opt, scope, home, readJson, ident, stable, ensure } from './config.js';
import { Api } from './http.js';
import { type Missing } from './policy.js';
import {
  byId,
  uid,
  walk,
  parent,
  keyOf,
  kids,
  entries,
  clean,
  loadPage,
  revision,
  guardModel,
  inspect,
} from './tree.js';

type Change = {
  kind: 'patch' | 'insert' | 'move' | 'remove';
  id: string;
  key?: string;
  data?: Obj;
  dest?: string;
  before?: string;
};
export function expect(actual: string, o: Opt) {
  if (o.expect) ensure(actual === o.expect, '版本指纹已变化，请重新预览');
}
export async function free(api: Api, ids: string[]) {
  ensure(new Set(ids).size === ids.length, '新节点存在重复 UID');
  for (let i = 0; i < ids.length; i += 35) {
    const list = await api.request('uiSchemas:list', {
      filter: { 'x-uid': { $in: ids.slice(i, i + 35) } },
      fields: ['x-uid'],
      pageSize: 100,
    });
    ensure(Array.isArray(list) && !list.length, '节点 UID 已占用，已停止以避免移动其他页面的节点');
  }
}
export class Draft {
  readonly missing: Missing[] = [];
  readonly initializations: Obj[] = [];
  readonly removedBlocks: {
    uid: string;
    type: string;
    collection: string;
    tab: string;
    layoutUid: string;
  }[] = [];
  readonly root: Obj;
  readonly changes: Change[] = [];
  readonly undo: Change[] = [];
  readonly models = new Set<string>();
  reversible = true;
  constructor(schema: Obj) {
    this.root = clean(schema);
  }
  patch(node: Obj, data: Obj) {
    const patch: Obj = {},
      old: Obj = {};
    for (const [k, v] of Object.entries(data)) {
      const inputControl =
        k === 'x-component' &&
        node['x-settings'] === 'fieldSettings:FilterFormItem' &&
        ['CollectionField', 'Input', 'DatePicker'].includes(v);
      const formDisabled = k === 'x-disabled' && node['x-decorator'] === 'FormItem' && typeof v === 'boolean';
      const prior = node['x-decorator-props'];
      const subtableMode =
        k === 'x-component' &&
        ['AssociationField.SubTable', 'AssociationField.SubTableV2'].includes(node[k]) &&
        ['AssociationField.SubTable', 'AssociationField.SubTableV2'].includes(v);
      const subtableTitle =
        k === 'x-decorator-props' &&
        node['x-component'] === 'CollectionField' &&
        node['x-decorator'] === 'FormItem' &&
        kids(node).some((n) => n['x-component'] === 'AssociationField.SubTableV2') &&
        typeof v?.showTitle === 'boolean' &&
        stable(v) === stable({ ...prior, showTitle: v.showTitle });
      const linkContext =
        k === 'x-action-context' &&
        node['x-component'] === 'CollectionField' &&
        node['x-read-pretty'] === true &&
        !node[k] &&
        stable(v) ===
          stable({
            collection: node['x-collection-field']?.split('.')[0],
            dataSource: 'main',
          });
      const sorting =
        k === 'x-decorator-props' &&
        node['x-decorator'] === 'PerformanceTableProvider' &&
        Array.isArray(v?.params?.sort) &&
        v.params.sort.every(
          (name: unknown) => typeof name === 'string' && /^-?[A-Za-z_][A-Za-z0-9_]*$/.test(name),
        ) &&
        stable(v) === stable({ ...prior, params: { ...prior?.params, sort: v.params.sort } });
      const pagination =
        k === 'x-decorator-props' &&
        node['x-decorator'] === 'PerformanceTableProvider' &&
        Number.isInteger(v?.params?.pageSize) &&
        v.params.pageSize >= 1 &&
        v.params.pageSize <= 200 &&
        stable(v) === stable({ ...prior, params: { ...prior?.params, pageSize: v.params.pageSize } });
      ensure(
        inputControl ||
          subtableMode ||
          subtableTitle ||
          linkContext ||
          formDisabled ||
          sorting ||
          pagination ||
          [
            'x-component-props',
            'x-action-settings',
            'x-filter-operator',
            'required',
            'title',
            'default',
          ].includes(k),
        '不允许修改此配置',
      );
      if (stable(node[k]) === stable(v)) continue;
      if (node[k] === undefined || (subtableTitle && prior?.showTitle === undefined)) this.reversible = false;
      old[k] = node[k];
      patch[k] = v;
    }
    if (!Object.keys(patch).length) return;
    this.changes.push({ kind: 'patch', id: uid(node), data: patch });
    this.undo.unshift({ kind: 'patch', id: uid(node), data: old });
    Object.assign(node, patch);
  }
  insert(dest: Obj, key: string, data: Obj, before?: Obj) {
    const node = clean(data);
    const id = uid(node);
    ensure(!walk(this.root).some((x) => uid(x) === id), '节点已存在');
    this.place(dest, key, node, before);
    this.changes.push({
      kind: 'insert',
      id,
      key,
      dest: uid(dest),
      data: structuredClone(node),
      before: before && uid(before),
    });
    this.undo.unshift({ kind: 'remove', id });
    return node;
  }
  private place(dest: Obj, key: string, node: Obj, before?: Obj) {
    ident(key, '节点名称');
    ensure(!Object.hasOwn(dest.properties || {}, key), '同名节点已存在 ' + key);
    const list = entries(dest);
    const index = before ? kids(dest).indexOf(before) : list.length;
    ensure(index >= 0, '排序目标不属于同一个容器');
    list.splice(index, 0, [key, node]);
    dest.properties = Object.fromEntries(list);
  }
  remove(node: Obj) {
    const p = parent(this.root, node),
      key = keyOf(p, node),
      next = kids(p)[kids(p).indexOf(node) + 1];
    this.changes.push({ kind: 'remove', id: uid(node) });
    this.undo.unshift({
      kind: 'insert',
      id: uid(node),
      key,
      dest: uid(p),
      data: structuredClone(node),
      before: next && uid(next),
    });
    delete p.properties[key];
  }
  move(node: Obj, dest: Obj, before?: Obj) {
    const p = parent(this.root, node),
      key = keyOf(p, node),
      next = kids(p)[kids(p).indexOf(node) + 1];
    if (p === dest && (next === before || node === before)) return;
    ensure(!walk(node).includes(dest), '不能把节点放入自身');
    delete p.properties[key];
    this.place(dest, key, node, before);
    this.changes.push({ kind: 'move', id: uid(node), dest: uid(dest), before: before && uid(before) });
    this.undo.unshift({ kind: 'move', id: uid(node), dest: uid(p), before: next && uid(next) });
  }
  replay(c: Change) {
    if (c.kind === 'patch') return this.patch(byId(this.root, c.id), c.data!);
    if (c.kind === 'remove') return this.remove(byId(this.root, c.id));
    const p = byId(this.root, c.dest!),
      ref = c.before ? byId(this.root, c.before) : undefined;
    if (c.kind === 'move') return this.move(byId(this.root, c.id), p, ref);
    ensure(c.kind === 'insert', '备份操作无效');
    this.insert(p, c.key!, c.data!, ref);
  }
}
function history(api: Api, page: string) {
  return join(home, 'history', scope(api.target), ident(page));
}
// 两次写请求不共享事务。持久化每一步，异常后先回读再决定如何处理。
export function creationLog(api: Api, page: string, details: Obj) {
  const dir = history(api, page);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const operation = randomUUID(),
    file = join(dir, operation + '.json');
  const created = new Date().toISOString();
  function save(status: string) {
    const tmp = file + '.' + randomUUID();
    writeFileSync(
      tmp,
      JSON.stringify({
        ...details,
        operation,
        page,
        scope: scope(api.target),
        created,
        status,
        reversible: false,
      }),
      { flag: 'wx', mode: 0o600 },
    );
    renameSync(tmp, file);
  }
  save('route-pending');
  return { operation, save };
}
export function pageBackup(api: Api, id: string, o: Opt) {
  const backup = ident(o.backup, '恢复记录');
  const record = readJson(join(history(api, id), backup + '.json'));
  ensure(
    record.scope === scope(api.target) &&
      record.page === id &&
      record.status === 'verified' &&
      record.reversible,
    '不是本环境下可恢复的记录',
  );
  return record;
}
export function restore(api: Api, d: Draft, o: Opt) {
  const record = pageBackup(api, uid(d.root), o);
  const current = revision(d.root);
  for (const model of record.models) {
    guardModel(api.target, model);
    d.models.add(model);
  }
  if (current === record.before) return;
  ensure(current === record.after, '备份后页面已变化，不能覆盖后续改动');
  for (const step of record.undo) d.replay(step);
  ensure(revision(d.root) === record.before, '无法准确重建原配置');
}
async function apply(api: Api, changes: Change[]) {
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (change.kind === 'patch') {
      const patches = [];
      do {
        patches.push({ 'x-uid': changes[i].id, ...changes[i].data });
        i++;
      } while (changes[i]?.kind === 'patch');
      i--;
      await api.request('uiSchemas:batchPatch', {}, patches);
    } else if (change.kind === 'remove') await api.request('uiSchemas:remove/' + ident(change.id), {}, {});
    else
      await api.request(
        'uiSchemas:insertAdjacent/' + ident(change.before || change.dest!),
        { position: change.before ? 'beforeBegin' : 'beforeEnd' },
        change.kind === 'move' ? { 'x-uid': change.id } : { ...change.data, name: change.key },
      );
  }
}
export async function commit(api: Api, page: Obj, d: Draft, cmd: string, o: Opt) {
  const before = revision(page.schema),
    after = revision(d.root);
  expect(before, o);
  const changed = before !== after;
  const ids = walk(d.root).map(uid);
  ensure(new Set(ids).size === ids.length, '配置中有重复 UID');
  const info = {
    page: page.id,
    missing: d.missing,
    ...(d.initializations.length ? { initializations: d.initializations } : {}),
    ...(d.removedBlocks.length ? { removedBlocks: d.removedBlocks } : {}),
    link: api.target.url + '/admin/' + page.id,
    before,
    after,
    changed,
    reversible: d.reversible,
    ...(['page fill', 'table popups'].includes(cmd) && o['dry-run'] ? { structure: inspect(d.root) } : {}),
    changes: d.changes.map(({ kind, id, key, data, dest, before }) => ({
      kind,
      id,
      key,
      dest,
      before,
      properties: kind === 'patch' ? Object.keys(data!) : undefined,
    })),
    options: Object.fromEntries(
      Object.entries(o).filter(([k]) => !['json', 'expect', 'dry-run', 'env', 'page'].includes(k)),
    ),
  };
  if (!changed) return { ...info, status: d.missing.length ? 'skipped' : 'unchanged' };
  const additions = d.changes.filter((c) => c.kind === 'insert').flatMap((c) => walk(c.data!).map(uid));
  await free(api, additions);
  if (o['dry-run']) return { ...info, status: 'preview' };
  const current = await loadPage(api, page.id, true);
  ensure(
    current.route.id === page.route.id && revision(current.schema) === before,
    '页面已被其他人修改，请重新预览',
  );
  const dir = history(api, page.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const backup = randomUUID(),
    file = join(dir, backup + '.json');
  const record = {
    scope: scope(api.target),
    page: page.id,
    command: cmd,
    models: [...d.models],
    created: new Date().toISOString(),
    before,
    after,
    reversible: d.reversible,
    undo: d.undo,
    steps: d.changes,
  };
  function save(status: string) {
    const temp = file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify({ ...record, status }), { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  }
  save('pending');
  try {
    await apply(api, d.changes);
    const reread = await loadPage(api, page.id, true);
    ensure(revision(reread.schema) === after, '回读与预计的页面配置不一致');
    save('verified');
    return { ...info, backup, status: 'verified' };
  } catch (e) {
    throw Error('变更可能部分完成，先回读页面，未自动重试。记录 ' + backup + '。' + (e as Error).message);
  }
}
