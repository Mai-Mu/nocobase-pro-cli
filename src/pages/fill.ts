import { type Opt, ensure, readJson } from '../config.js';
import type { Api } from '../http.js';
import type { Draft } from '../edit.js';
import { component, guardModel, kids, one, revision, uid, modelName, walk } from '../tree.js';
import { pageLog } from './changelog.js';
import { pagePlan } from '../create.js';
import { stableId } from '../template.cjs';
import { upgradeWorkspace } from './upgrade.js';

export async function fillPage(api: Api, d: Draft, o: Opt) {
  const input = readJson(o.file);
  if (o.upgrade) ensure(input.view === 'workspace', '升级仅支持 workspace 蓝图');
  guardModel(api.target, input.collection);
  const grid = one(
    kids(d.root).filter((n) => component(n) === 'Grid' && (!o.tab || uid(n) === o.tab)),
    '目标页签',
  );
  ensure(typeof input.key === 'string' && /^[a-z][a-z0-9_-]{2,64}$/.test(input.key), '页面 key 格式不正确');
  const { plan, missing } = await pagePlan(
    api,
    { ...input, key: 'p-' + stableId(uid(grid), input.key) },
    uid(d.root),
  );
  d.missing.push(...missing);
  if (!plan) return;
  const log = pageLog(d.root);
  const before = log?.grid === grid ? log.row : undefined;
  const current = kids(grid).filter((n) => n !== before);
  const rows = kids(one(kids(plan.schema), '蓝图页签'));
  if (current.length === rows.length && current.every((n, i) => revision(n) === revision(rows[i]))) return;
  if (current.length) ensure(o.upgrade, '目标页签非空，已保留原配置，请使用增量命令');
  d.models.add(input.collection);
  if (input.view === 'workspace')
    for (const n of walk(plan.schema)) {
      const name = modelName(n);
      if (name) {
        guardModel(api.target, name);
        d.models.add(name);
      }
    }
  if (o.upgrade) return upgradeWorkspace(api, d, o, grid, current, rows, input.collection);
  for (const row of rows) d.insert(grid, 'list_' + uid(row), row, before);
}
