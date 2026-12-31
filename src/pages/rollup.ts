import { type Obj, ensure, ident } from '../config.js';
import { label } from '../factory.js';
import { field, guardModel } from '../tree.js';
import { type Context, checkKeys, node } from './forms.js';

// 按人员等单值关联去重。同一对象多次出现时，以明细日期、单据时间和编号确定最新一条。
export function summaryContent(data: Obj[], config: Obj) {
  const escape = (s: string) => s.replace(/[&<>"'{}]/g, (x) => '&#' + x.charCodeAt(0) + ';');
  if (!Array.isArray(data) || data.length !== 1) return '';
  const row = data[0],
    result: string[] = [];
  function metric(name: string, n: number | null) {
    result.push(
      '<div style="min-width:128px;flex:1;border-left:3px solid #1677ff;padding:0 16px"><div style="font-size:13px;color:var(--colorTextSecondary)">' +
        escape(name) +
        '</div><strong style="font-size:23px;line-height:36px">' +
        (n === null ? '—' : n) +
        '</strong></div>',
    );
  }
  for (const rule of config.rules) {
    const groups = new Map<string, { order: string; selected: boolean }>();
    const base = row[rule.source];
    let complete = Array.isArray(base) && (!config.group || row[config.group]?.id != null);
    for (const doc of Array.isArray(base) ? base : []) {
      if (config.group && doc?.[config.group]?.id == null) {
        complete = false;
        continue;
      }
      if (config.group && String(doc[config.group].id) !== String(row[config.group].id)) continue;
      if (Object.keys(rule.where).some((k) => doc[k] === undefined)) {
        complete = false;
        continue;
      }
      if (!Object.entries(rule.where).every(([k, v]) => doc[k] === v)) continue;
      const lines = rule.lines ? doc[rule.lines] : [doc];
      if (!Array.isArray(lines)) {
        complete = false;
        continue;
      }
      for (const line of lines) {
        if (line[rule.key] === undefined) {
          complete = false;
          continue;
        }
        const id = line[rule.key]?.id;
        if (id == null) continue;
        const previous = groups.get(String(id));
        const order = rule.lines
          ? [line[rule.date], doc[rule.time], doc[rule.code], doc.id, line.id]
              .map((x) => String(x ?? ''))
              .join('|')
          : '';
        if (rule.subset && line[rule.subset.field] === undefined) complete = false;
        if (!previous || order.localeCompare(previous.order, 'zh', { numeric: true }) >= 0)
          groups.set(String(id), {
            order,
            selected: !!rule.subset && line[rule.subset.field] === rule.subset.value,
          });
      }
    }
    metric(rule.title, complete ? groups.size : null);
    if (rule.subset)
      metric(rule.subset.title, complete ? [...groups.values()].filter((v) => v.selected).length : null);
  }
  return (
    '<div style="display:flex;gap:18px;flex-wrap:wrap;margin:6px 0 14px">' +
    result.join('') +
    '</div><div style="font-size:12px;color:var(--colorTextSecondary)">' +
    escape(config.caption) +
    '</div>'
  );
}

export async function summaryBlock(ctx: Context, parent: Obj, input: Obj) {
  checkKeys(input, 'group caption rules', '明细汇总');
  ensure(
    Array.isArray(input.rules) && input.rules.length > 0 && input.rules.length <= 4,
    '请指定一至四组汇总规则',
  );
  const columns = new Set<string>(['id']);
  const group = input.group && field(parent, ident(input.group));
  if (group) {
    ensure(group.type === 'belongsTo', '汇总分组需要单值关联');
    columns.add(group.name + '.id');
  }
  const config: Obj = { group: group?.name, caption: label(input.caption), rules: [] };
  function choice(model: Obj, k: string, v: string) {
    const item = field(model, ident(k));
    ensure(
      item.interface === 'select' &&
        item.uiSchema?.['x-display'] !== 'hidden' &&
        item.uiSchema?.enum?.some((x: Obj) => x.value === v),
      '汇总条件不是有效单选值',
    );
    return label(v);
  }
  async function many(model: Obj, name: string) {
    const rel = field(model, ident(name));
    ensure(rel.type === 'hasMany' && rel.interface === 'o2m', '汇总只支持已有一对多关系');
    guardModel(ctx.api.target, rel.target);
    const target = await ctx.api.collection(rel.target);
    ensure(
      field(target, 'id').primaryKey &&
        target.fields.some(
          (f: Obj) => f.type === 'belongsTo' && f.target === model.name && f.foreignKey === rel.foreignKey,
        ),
      '汇总明细需要主键和正确的反向关联',
    );
    return target;
  }
  for (const rule of input.rules) {
    checkKeys(rule, 'source where lines key title date time code subset', '汇总规则');
    const doc = await many(parent, rule.source);
    const prefix = rule.source + '.';
    columns.add(prefix + 'id');
    const where: Obj = {};
    ensure(
      rule.where &&
        typeof rule.where === 'object' &&
        !Array.isArray(rule.where) &&
        Object.keys(rule.where).length,
      '需要明确汇总范围',
    );
    for (const [k, v] of Object.entries<string>(rule.where)) {
      where[k] = choice(doc, k, v);
      columns.add(prefix + k);
    }
    if (group) {
      const nested = field(doc, group.name);
      ensure(nested.type === 'belongsTo' && nested.target === group.target, '汇总分组不匹配');
      columns.add(prefix + group.name + '.id');
    }
    const table = rule.lines ? await many(doc, rule.lines) : doc;
    const head = rule.lines ? prefix + rule.lines + '.' : prefix;
    const key = field(table, ident(rule.key));
    ensure(
      key.type === 'belongsTo' && key.interface === 'm2o' && (key.targetKey || 'id') === 'id',
      '汇总去重需要多对一字段',
    );
    guardModel(ctx.api.target, key.target);
    columns.add(head + 'id');
    columns.add(head + key.name + '.id');
    const entry: Obj = { source: rule.source, where, title: label(rule.title), key: key.name };
    if (rule.lines) {
      for (const [k, model, types, path] of [
        ['date', table, ['date'], head],
        ['time', doc, ['createdAt', 'datetime', 'datetimeNoTz'], prefix],
        ['code', doc, ['sequence', 'input', 'sequencev2'], prefix],
      ] as const) {
        const f = field(model, ident(rule[k]));
        ensure(
          (types as readonly string[]).includes(f.interface) && f.uiSchema?.['x-display'] !== 'hidden',
          '汇总排序字段类型不符',
        );
        columns.add(path + f.name);
        entry[k] = f.name;
      }
      entry.lines = rule.lines;
    } else
      ensure(!rule.subset && !rule.date && !rule.time && !rule.code, '二次统计仅用于按日期取最新明细的汇总');
    if (rule.subset) {
      checkKeys(rule.subset, 'field value title', '二次统计');
      const sub = rule.subset;
      entry.subset = {
        title: label(sub.title),
        field: sub.field,
        value: choice(table, sub.field, sub.value),
      };
      columns.add(head + sub.field);
    }
    config.rules.push(entry);
  }
  return node(
    'CardItem',
    {
      'x-acl-action': parent.name + ':list',
      'x-decorator': 'List.Decorator',
      'x-use-decorator-props': 'useListBlockDecoratorProps',
      'x-decorator-props': {
        collection: parent.name,
        dataSource: 'main',
        readPretty: true,
        action: 'list',
        params: {
          pageSize: 2,
          filter: { $and: [{ id: { $eq: '{{$nPopupRecord.id}}' } }] },
          fields: [...columns],
          appends: [],
        },
        runWhenParamsChanged: true,
        rowKey: 'id',
      },
      'x-component-props': { size: 'small' },
    },
    {
      list: node('Markdown.Void', {
        type: 'array',
        'x-read-pretty': true,
        'x-component-props': {
          content: '{{ (' + summaryContent.toString() + ')($self.value,' + JSON.stringify(config) + ') }}',
        },
      }),
    },
  );
}
