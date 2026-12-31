import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalog } from './catalog.js';
import { ensure, home, ident, readJson, scope, sha, stable, type Obj, type Opt } from './config.js';
import type { Api } from './http.js';

type Catalog = Awaited<ReturnType<typeof catalog>>;
type Change = { id?: string; name: string; previous?: string; add: string[]; remove: string[] };
type Step =
  | { kind: 'create'; name: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'assign'; tables: string[]; ids: string[] };

function keys(obj: Obj, allow: string[]) {
  ensure(
    obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every((k) => allow.includes(k)),
    '表分类清单格式错误或包含多余字段',
  );
}
function title(name: unknown) {
  ensure(
    typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 100 &&
      name === name.trim() &&
      !/[{}\x00-\x1f]/.test(name),
    '分类名需为普通文本',
  );
  return name;
}

function snapshot(data: Catalog) {
  return sha(
    stable({
      ...data,
      categories: [...data.categories].sort((a, b) => Number(a.id) - Number(b.id)),
      collections: [...data.collections].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    }),
  );
}

function checkRename(data: Catalog, id: string, allowed: Set<string>, next: string) {
  const old = data.categories.find((c) => c.id === id);
  ensure(
    old &&
      old.inScope === old.total &&
      data.collections.every((c) => !c.categoryIds.includes(id) || allowed.has(c.name)),
    '改名将影响范围外或未列入清单的表，已停止',
  );
  ensure(!data.categories.some((c) => c.name === next && c.id !== id), '已有同名目标分类');
}

// 只在清单声明的分类间调整列出的表，保留其他维度的标签和未选表。
export function planCategories(data: Catalog, file: Obj) {
  keys(file, ['groups', 'includeHidden']);
  ensure(Array.isArray(file.groups) && file.groups.length, '需要非空 groups 分类清单');
  ensure(
    file.includeHidden === undefined || typeof file.includeHidden === 'boolean',
    'includeHidden 需要布尔值',
  );
  const tables = new Map(data.collections.map((t) => [t.name, t]));
  const targets = new Map<string, string>();
  const names = new Set<string>(),
    ids = new Set<string>();
  const changes: Change[] = [];
  for (const group of file.groups) {
    keys(group, ['name', 'from', 'collections']);
    const name = title(group.name);
    ensure(!names.has(name), '清单中分类重复 ' + name);
    names.add(name);
    ensure(Array.isArray(group.collections) && group.collections.length, '每个分类至少指定一张表');
    for (const item of group.collections) {
      const table = ident(item, '表名');
      ensure(data.prefix && table.startsWith(data.prefix), '表超出环境前缀 ' + table);
      const row = tables.get(table);
      ensure(row, '表不存在或不可见 ' + table);
      ensure(!row.hidden || file.includeHidden === true, '隐藏表需要清单明确 includeHidden ' + table);
      ensure(!targets.has(table), '同一张表只能指定一个目标分类 ' + table);
      targets.set(table, name);
    }
    const matches = data.categories.filter((c) => c.name === name);
    ensure(matches.length <= 1, '存在重名分类 ' + name);
    let existing = matches[0],
      previous: string | undefined;
    if (group.from !== undefined) {
      keys(group.from, ['id', 'name']);
      const oldName = title(group.from.name);
      const old = data.categories.find((c) => c.id === String(group.from.id));
      ensure(old && (old.name === oldName || old.name === name), '旧分类 ID 或名称已变化');
      ensure(!existing || existing.id === old.id, '已有同名目标分类 ' + name);
      existing = old;
      if (old.name !== name) previous = old.name;
    }
    if (existing) {
      ensure(!ids.has(existing.id), '复用了同一分类 ID');
      ids.add(existing.id);
    }
    changes.push({ id: existing?.id, name, previous, add: [], remove: [] });
  }
  const allowed = new Set(targets.keys());
  for (const c of changes) {
    if (c.previous) checkRename(data, c.id!, allowed, c.name);
    for (const [table, group] of targets) {
      const member = c.id && tables.get(table)!.categoryIds.includes(c.id);
      if (group === c.name && !member) c.add.push(table);
      if (group !== c.name && member) c.remove.push(table);
    }
  }
  return changes.filter((c) => !c.id || c.previous || c.add.length || c.remove.length);
}

function invert(data: Catalog, log: Obj, envScope: string) {
  ensure(
    log.scope === envScope &&
      log.command === 'collection categorize' &&
      log.status === 'verified' &&
      log.after === snapshot(data),
    '备份与环境不符、未验证或分类已变动',
  );
  const allowed = new Set<string>(log.selected);
  for (const name of allowed) ensure(ident(name).startsWith(data.prefix), '备份超出表名前缀');
  return log.changes.map((change: Change): Change => {
    const current = data.categories.find((c) => c.id === change.id);
    ensure(current && current.name === change.name, '备份中的分类已变动');
    const dest = title(change.previous ?? current.name);
    if (change.previous) checkRename(data, current.id, allowed, dest);
    for (const t of [...change.add, ...change.remove]) ensure(allowed.has(t), '备份关联超出原清单');
    return {
      id: current.id,
      name: dest,
      previous: change.previous ? current.name : undefined,
      add: change.remove,
      remove: change.add,
    };
  }) as Change[];
}

function save(dir: string, log: Obj) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, log.backup + '.json'),
    tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(log), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
}

export async function categorize(api: Api, cmd: string, o: Opt, send: (step: Step) => Promise<any>) {
  const restoring = cmd === 'collection restore-categories';
  ensure(restoring || cmd === 'collection categorize', '未知表分类命令');
  const p = api.target;
  ensure(o.env === p.alias && p.prefix, '请明确环境及表名前缀');
  const envScope = scope(p);
  const dir = join(home, 'history', envScope, 'collection-categories');
  const input = readJson(restoring ? join(dir, ident(o.backup, '备份编号') + '.json') : o.file);
  const data = await catalog(api);
  const changes = restoring ? invert(data, input, envScope) : planCategories(data, input);
  const selected: string[] = restoring ? input.selected : input.groups.flatMap((g: Obj) => g.collections);
  const initial = snapshot(data);
  const before = sha(stable([envScope, cmd, initial, input]));
  const info = { before, changes, selectedCount: selected.length, retainsNewCategories: true };
  if (!changes.length) return { ...info, status: 'unchanged', valid: true };
  if (o['dry-run']) return { ...info, status: 'preview' };
  ensure(p.mode === 'sandbox', '只读环境禁止写入');
  ensure(o.expect === before, '清单、环境或分类已变化，请重新预览');
  const log: Obj = {
    scope: envScope,
    command: cmd,
    backup: randomUUID(),
    created: new Date().toISOString(),
    before,
    initial,
    changes,
    selected,
    status: 'pending',
    steps: [],
  };
  const backup = log.backup;
  save(dir, log);

  // 先准备分类，同一组新旧关系一次切换，最后处理改名。每一步回读后才继续。
  async function apply(step: Step) {
    log.pending = step;
    save(dir, log);
    const result = await send(step);
    if (step.kind === 'create') {
      const id = String(result?.id);
      ensure(/^[1-9]\d*$/.test(id) && !data.categories.some((g) => g.id === id), '新增分类未返回有效 ID');
      changes.find((c) => c.name === step.name)!.id = id;
      data.categories.push({ id, name: step.name, total: 0, inScope: 0, color: result.color || 'default' });
    } else if (step.kind === 'rename') {
      data.categories.find((g) => g.id === step.id)!.name = step.name;
    } else {
      for (const name of step.tables) {
        const row = data.collections.find((v) => v.name === name)!;
        for (const group of data.categories) {
          const delta = Number(step.ids.includes(group.id)) - Number(row.categoryIds.includes(group.id));
          group.total += delta;
          group.inScope += delta;
        }
        row.categoryIds = step.ids;
      }
    }
    ensure(snapshot(await catalog(api)) === snapshot(data), '分类回读与预期不符');
    log.steps.push(step);
    delete log.pending;
    save(dir, log);
  }
  try {
    // 提交时重新读取一次起始状态，每一步的回读也作为下一步的输入。
    ensure(snapshot(await catalog(api)) === initial, '分类在执行期间发生变化');
    for (const c of changes) if (!c.id) await apply({ kind: 'create', name: c.name });
    const batches = new Map<string, { ids: string[]; tables: string[] }>();
    for (const table of data.collections) {
      const next = new Set(table.categoryIds);
      for (const change of changes) {
        if (change.add.includes(table.name)) next.add(change.id!);
        if (change.remove.includes(table.name)) next.delete(change.id!);
      }
      const ids = [...next].sort();
      if (stable(ids) === stable(table.categoryIds)) continue;
      const key = stable([table.categoryIds, ids]);
      if (!batches.has(key)) batches.set(key, { ids, tables: [] });
      batches.get(key)!.tables.push(table.name);
    }
    for (const { tables, ids } of batches.values())
      for (let i = 0; i < tables.length; i += 25)
        await apply({ kind: 'assign', ids, tables: tables.slice(i, i + 25) });
    for (const c of changes) if (c.previous) await apply({ kind: 'rename', id: c.id!, name: c.name });
    log.status = 'verified';
    log.after = snapshot(data);
    save(dir, log);
    return { ...info, status: 'verified', valid: true, backup, after: log.after };
  } catch (e) {
    log.status = 'interrupted';
    save(dir, log);
    throw Error(
      (e instanceof Error ? e.message : '分类调整中断') +
        '。操作记录 ' +
        backup +
        '，请先用 collection list 回读，再按当前状态预览。',
    );
  }
}
