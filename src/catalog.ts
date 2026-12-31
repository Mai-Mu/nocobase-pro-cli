import { ensure, ident, readJson, type Obj, type Opt } from './config.js';
import type { Api } from './http.js';
import { summaryField, guardModel, field } from './tree.js';

function selectKeys(source: Obj, keys: string) {
  return Object.fromEntries(
    keys
      .split(' ')
      .filter((k) => Object.hasOwn(source, k))
      .map((k) => [k, source[k]]),
  );
}

// 只读表结构。排除内部标识、缓存、钩子和数据源连接选项。
export function fieldDefinition(f: Obj) {
  return {
    ...selectKeys(
      f,
      'name type interface primaryKey autoIncrement allowNull unique field trim precision scale length defaultValue patterns pattern target foreignKey sourceKey targetKey otherKey through onDelete onUpdate constraints reverseKey timezone description hidden sort format dataType',
    ),
    uiSchema:
      f.uiSchema &&
      selectKeys(
        f.uiSchema,
        'title type x-component required x-read-pretty x-component-props enum x-validator',
      ),
  };
}
export function collectionDefinition(m: Obj) {
  return {
    ...selectKeys(
      m,
      'name title template autoGenId titleField timestamps createdBy updatedBy underscored sortable logging filterTargetKey description',
    ),
    fields: m.fields.map(fieldDefinition),
  };
}

// 配置表精确查 ID。仅输出给定值的匹配结果，重复匹配不自动选取。
export async function lookupIds(api: Api, o: Opt) {
  guardModel(api.target, o.name);
  const values = o.values.split(',').map((v) => v.trim());
  ensure(
    values.length <= 30 &&
      new Set(values).size === values.length &&
      values.every((v) => v && v.length <= 120 && !/[{}\x00-\x1f]/.test(v)),
    '请输入 1 到 30 个不重复的精确值',
  );
  const table = await api.collection(o.name);
  const match = field(table, o.field);
  ensure(
    match.interface === 'input' && match.type === 'string' && field(table, 'id').primaryKey,
    '仅支持普通单行文本和 id 主键',
  );
  const rows = await api.request(o.name + ':list', {
    filter: { [o.field]: { $in: values } },
    fields: ['id', o.field],
    pageSize: 100,
  });
  ensure(
    Array.isArray(rows) &&
      rows.length < 100 &&
      rows.every((r) => values.includes(r[o.field]) && r.id != null),
    '查询结果不完整或包含非精确匹配，请缩小范围',
  );
  const result = values.map((value) => {
    const found = rows.filter((r) => r[o.field] === value);
    return {
      value,
      status: found.length > 1 ? 'ambiguous' : found.length ? 'matched' : 'notFound',
      id: found.length === 1 ? found[0].id : undefined,
    };
  });
  return { name: o.name, field: o.field, rows: result };
}

export type Category = { id: string; name: string; color: string; total: number; inScope: number };
type Entry = {
  key: string;
  name: string;
  title: string;
  hidden: boolean;
  categoryIds: string[];
  fields?: Obj[];
};

function categoryId(value: unknown) {
  const id = String(value);
  ensure(/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)), '分类 ID 无效');
  return id;
}

// 使用主数据源管理器的多对多分类。全量统计分类成员，输出只展示范围内的表。
export async function catalog(api: Api, prefix = api.target.prefix || '') {
  const [groups, rows] = await Promise.all([
    api.request('collectionCategories:list', { paginate: false, sort: ['sort'] }),
    api.request('collections:list', {
      paginate: false,
      sort: ['name'],
      fields: ['key', 'name', 'title', 'hidden'],
      appends: ['category'],
    }),
  ]);
  ensure(Array.isArray(groups) && Array.isArray(rows), '未取到完整的主数据源表分类');
  const byId = new Map<string, Category>();
  for (const item of groups) {
    const id = categoryId(item.id);
    ensure(typeof item.name === 'string' && !byId.has(id), '分类名称缺失或 ID 重复');
    byId.set(id, { id, name: item.name, color: item.color || 'default', total: 0, inScope: 0 });
  }
  const names = new Set<string>();
  const collections: Entry[] = [];
  for (const row of rows) {
    ensure(
      typeof row.name === 'string' && !names.has(row.name) && Array.isArray(row.category),
      '表名重复或缺少分类关联，无法确认主数据源清单',
    );
    names.add(row.name);
    const matches = row.name.startsWith(prefix);
    const categoryIds: string[] = row.category.map((c: Obj) => categoryId(c.id)).sort();
    ensure(categoryIds.length === new Set(categoryIds).size, '同一张表存在重复分类关联');
    for (const id of categoryIds) {
      const cat = byId.get(id);
      ensure(cat, '分类目录已变动或不可见，请重新盘点');
      cat.total++;
      if (matches) cat.inScope++;
    }
    if (matches)
      collections.push({
        key: row.key,
        name: row.name,
        title: row.title || '',
        hidden: !!row.hidden,
        categoryIds,
      });
  }
  return { prefix, categories: [...byId.values()], collections };
}

// 按已确认的表名分批取字段，避免逐表请求或把无关表定义放入输出。
async function appendFields(api: Api, collections: Entry[]) {
  for (let i = 0; i < collections.length; i += 30) {
    const batch = collections.slice(i, i + 30);
    const rows = await api.request('collections:list', {
      paginate: false,
      filter: { name: { $in: batch.map((v) => v.name) } },
      appends: ['fields'],
    });
    ensure(Array.isArray(rows) && rows.length === batch.length, '字段批量查询不完整，请重新盘点');
    for (const table of batch) {
      const item = rows.find((v) => v.name === table.name);
      ensure(Array.isArray(item?.fields), '未返回字段清单 ' + table.name);
      table.fields = item.fields.map(summaryField);
    }
  }
}

// 只匹配给定的物理标识。近似标题和“已有字段是否足够”等语义判断由实施人员核实。
export function compareCatalog(data: Awaited<ReturnType<typeof catalog>>, file: Obj) {
  ensure(
    Array.isArray(file?.expected) && file.expected.length && Object.keys(file).length === 1,
    '需要 expected 对照清单',
  );
  const actual = new Set(data.collections.map((t) => t.name));
  const known = new Set<string>();
  const rows = file.expected.map((row: Obj) => {
    ensure(
      row &&
        Object.keys(row).every((k) => ['name', 'aliases', 'label'].includes(k)) &&
        (row.aliases === undefined || Array.isArray(row.aliases)) &&
        (row.label === undefined || typeof row.label === 'string'),
      '表名对照格式错误',
    );
    const choices = [row.name, ...(row.aliases || [])];
    for (const name of choices) {
      ensure(ident(name, '候选表名').startsWith(data.prefix), '对照表超出查询前缀 ' + name);
      ensure(!known.has(name), '候选或别名重复 ' + name);
      known.add(name);
    }
    const matches = choices.filter((n) => actual.has(n));
    const status =
      matches.length > 1
        ? 'ambiguous'
        : matches.length === 0
          ? 'notFound'
          : matches[0] === row.name
            ? 'exact'
            : 'alias';
    return { name: row.name, label: row.label, matches, status };
  });
  const counts = { exact: 0, alias: 0, notFound: 0, ambiguous: 0 };
  for (const row of rows) counts[row.status as keyof typeof counts]++;
  return { counts, rows, unmapped: [...actual].filter((n) => !known.has(n)) };
}

export async function listCollections(api: Api, o: Opt) {
  const base = api.target.prefix || '';
  const prefix = o.prefix ? ident(o.prefix, '表名前缀') : base;
  ensure(prefix.startsWith(base), '查询前缀超出环境范围');
  const data = await catalog(api, prefix);
  const comparison = o.compare ? compareCatalog(data, readJson(o.compare)) : undefined;
  if (o['with-fields']) await appendFields(api, data.collections);
  const names = new Map(data.categories.map((c) => [c.id, c.name]));
  return {
    status: 'verified',
    valid: true,
    prefix,
    categories: data.categories,
    count: data.collections.length,
    hidden: data.collections.filter((t) => t.hidden).length,
    comparison,
    ungrouped: data.collections.filter((v) => !v.categoryIds.length).length,
    collections: data.collections.map((c) => ({
      ...c,
      fieldCount: c.fields?.length,
      categories: c.categoryIds.map((id) => names.get(id)),
    })),
  };
}
