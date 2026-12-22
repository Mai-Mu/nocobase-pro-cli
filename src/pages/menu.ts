import { type Obj, type Opt, ensure, ident, sha, stable, scope } from '../config.js';
import { Api } from '../http.js';
import { brief, guardParent, loadPage, one, revision } from '../tree.js';
import { creationLog, expect, free } from '../edit.js';
import { label, stableId } from '../factory.js';

function id(value: string) {
  ensure(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)), '需要有效的菜单 ID');
  return Number(value);
}
async function group(api: Api, key: string) {
  const item = one((await api.routes({ id: id(key) })) as Obj[], '菜单分组');
  ensure(item.type === 'group' && String(item.id) === key, '目标不是分组');
  return item;
}
const header = (r: Obj) => ({ ...brief(r), sort: r.sort });
const digest = (api: Api, value: unknown) => sha(stable([scope(api.target), value]));

async function readGroup(api: Api, o: Opt) {
  guardParent(api.target, o.parent);
  const root = await group(api, o.parent);
  const title = label(o.title),
    schemaUid = stableId(ident(o.key), 'group');
  const route = { type: 'group', title, parentId: root.id, schemaUid };
  const found = await api.routes({
    $or: [{ schemaUid }, { menuSchemaUid: schemaUid }, { parentId: root.id, title }],
  });
  const existing = found.length ? one(found as Obj[], '同名分组') : null;
  if (existing)
    ensure(
      existing.type === 'group' &&
        existing.schemaUid === schemaUid &&
        existing.parentId === root.id &&
        existing.title === title,
      '菜单同名或标识冲突',
    );
  let anchor: Obj | undefined;
  if (o.before) {
    anchor = one((await api.routes({ id: id(o.before) })) as Obj[], '参照菜单');
    ensure(
      anchor.parentId === root.id && anchor.id !== existing?.id && String(anchor.id) === o.before,
      '参照菜单不在同一分组',
    );
  }
  if (!existing) await free(api, [schemaUid]);
  const before = digest(api, [header(root), route, anchor && header(anchor), existing && header(existing)]);
  return { before, existing, route, anchor };
}

async function readMove(api: Api, o: Opt) {
  const source = await group(api, o.from),
    dest = await group(api, o.parent);
  ensure(source.id !== dest.id, '源分组和目标分组不能相同');
  // 两个分组必须直属本次授权的同一个父菜单。
  for (const g of [source, dest]) guardParent(api.target, g.parentId);
  const page = await loadPage(api, o.page);
  const { route: r } = page;
  const title = label(o.title ?? r.title);
  const existing = r.parentId === dest.id && r.title === title;
  ensure(existing || r.parentId === source.id, '页面不在指定源分组');
  const conflict = await api.routes({ parentId: dest.id, title });
  ensure(
    conflict.every((c: Obj) => c.id === r.id),
    '目标分组有同名菜单',
  );
  const content = revision(page.schema);
  const tabs = (r.children || []).map(header);
  const before = digest(api, [header(source), header(dest), header(r), content, tabs, title]);
  return { before, existing, from: header(r), to: { parentId: dest.id, title }, content, tabs };
}

export async function changeMenu(api: Api, cmd: string, o: Opt) {
  ensure(o['dry-run'] || o.expect, '菜单变更需要 --expect');
  if (cmd === 'group create') {
    const r = await readGroup(api, o);
    expect(r.before, o);
    const info = { before: r.before, route: r.route, anchor: r.anchor?.id };
    if (r.existing) return { ...info, status: 'unchanged', route: header(r.existing) };
    if (o['dry-run']) return { ...info, status: 'preview' };
    expect((await readGroup(api, o)).before, o);
    const log = creationLog(api, r.route.schemaUid, { command: cmd, ...info });
    await api.request('desktopRoutes:create', {}, r.route);
    log.save('verification-pending');
    const created = (await readGroup(api, o)).existing;
    ensure(created, '分组未能回读，请检查菜单');
    if (r.anchor && created.sort >= r.anchor.sort) {
      await api.request(
        'desktopRoutes:move',
        { sourceId: created.id, targetId: r.anchor.id, sortField: 'sort', method: 'insertBefore' },
        {},
      );
    }
    const check = await readGroup(api, o);
    ensure(
      check.existing &&
        check.existing.id === created.id &&
        (!check.anchor || check.existing.sort < check.anchor.sort),
      '请核对分组及顺序',
    );
    log.save('verified');
    return { ...info, status: 'verified', route: header(check.existing), operation: log.operation };
  }
  ensure(cmd === 'page move', '未知菜单操作');
  const r = await readMove(api, o);
  expect(r.before, o);
  if (r.existing || o['dry-run']) return { ...r, status: r.existing ? 'unchanged' : 'preview' };
  expect((await readMove(api, o)).before, o);
  const log = creationLog(api, r.from.schemaUid, { command: cmd, ...r });
  await api.request('desktopRoutes:update', { filterByTk: r.from.id }, r.to);
  log.save('verification-pending');
  const check = await readMove(api, o);
  ensure(
    check.existing &&
      check.from.id === r.from.id &&
      check.from.schemaUid === r.from.schemaUid &&
      check.content === r.content &&
      stable(check.tabs) === stable(r.tabs),
    '移动后回读不一致，请先检查路由、页签和页面',
  );
  log.save('verified');
  return { ...r, status: 'verified', route: check.from, operation: log.operation };
}
