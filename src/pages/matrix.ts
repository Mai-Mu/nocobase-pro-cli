import { type Obj, ensure, ident } from '../config.js';
import { label } from '../factory.js';
import { field, uid, guardModel } from '../tree.js';
import { enabled } from '../policy.js';
import { node, checkKeys, type Context } from './forms.js';

/**
 * 在原生列表已经按权限返回的行上执行纯展示计算。无请求、无 DOM 操作。
 * 日期使用浏览器本地日历日。开始生效的已审核记录优先，再按记录时间和业务编号降序。
 * 所有单元格仅渲染转义文本和预先构造的站内详情路径。
 */
export function matrixContent(input: Obj[], config: Obj, clock = new Date()): string {
  const date = (v: unknown) => String(v ?? '').slice(0, 10);
  const two = (n: number) => String(n).padStart(2, '0');
  const today = clock.getFullYear() + '-' + two(clock.getMonth() + 1) + '-' + two(clock.getDate());
  const str = (value: any) => String(value ?? '').trim();
  const esc = (value: any) =>
    str(value).replace(/[&<>"'{}\x00-\x1f]/g, (char) => '&#' + char.charCodeAt(0) + ';');
  const rows = Array.isArray(input) ? input : [];
  const tones = ['#64748b', '#b45309', '#047857'];
  const fill = ['#f1f5f9', '#fff7df', '#e2f8ee'];
  const pill = (i: number) =>
    '<span style="display:inline-block;color:' +
    tones[i] +
    ';background:' +
    fill[i] +
    ';border-radius:5px;line-height:24px;font-size:13px;white-space:nowrap;padding:0 10px">' +
    esc(config.levels[i]) +
    '</span>';
  const footer =
    '<div style="display:flex;align-items:center;gap:12px;margin-top:16px">' +
    [0, 1, 2].map(pill).join('') +
    '</div>';
  const message = (text: string) =>
    '<div style="padding:42px 12px;text-align:center;color:var(--colorTextSecondary);border:1px dashed var(--colorBorder);border-radius:8px">' +
    esc(text) +
    '</div>';
  const groups = new Map<
    string,
    { name: string; items: Map<string, Obj>; people: Map<string, Obj>; latest: Map<string, Obj> }
  >();
  const validDay = (d: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
  const rank = (r: Obj) => {
    if (r[config.approval] !== config.reviewed) return 0;
    return validDay(date(r[config.start])) && date(r[config.start]) <= today ? 2 : 1;
  };
  const compare = (a: Obj, b: Obj) =>
    rank(a) - rank(b) ||
    (Date.parse(a[config.time]) || 0) - (Date.parse(b[config.time]) || 0) ||
    str(a[config.code]).localeCompare(str(b[config.code]), 'zh', { numeric: true }) ||
    date(a[config.start]).localeCompare(date(b[config.start])) ||
    str(a.id).localeCompare(str(b.id), 'zh', { numeric: true });
  const test = (r: Obj, axis: Obj) =>
    axis.conditions.every(
      (c: Obj) => r?.[c.field] != null && (c.eq !== undefined ? r[c.field] === c.eq : r[c.field] !== c.ne),
    );
  const pair = (i: string, p: string) => JSON.stringify([i, p]);
  const cap = config.limit;
  if (rows.length >= cap)
    return config.download ? '' : message('记录较多，已停止汇总。请先在来源列表核对完整记录。');
  let unassigned = 0;
  for (const r of rows) {
    const obj = r[config.row.relation],
      who = r[config.col.relation],
      org = config.group ? r[config.group.relation] : null;
    if (!obj?.id || !who?.id || (config.group && !org?.id)) {
      unassigned++;
      continue;
    }
    const id = str(org?.id);
    if ([config.row, config.col].some((a) => a.org && str(r[a.relation]?.[a.org]?.id) !== id)) {
      unassigned++;
      continue;
    }
    if (config.reviewedAxes && (!test(obj, config.row) || !test(who, config.col))) continue;
    if (!groups.has(id))
      groups.set(id, {
        name: config.group ? str(org[config.group.label]) : '',
        items: new Map(),
        people: new Map(),
        latest: new Map(),
      });
    const group = groups.get(id)!;
    group.items.set(str(obj.id), obj);
    group.people.set(str(who.id), who);
    const key = pair(str(obj.id), str(who.id)),
      current = group.latest.get(key);
    if (!current || compare(r, current) > 0) group.latest.set(key, r);
  }
  const sub = 'font-size:12px;color:var(--colorTextSecondary);font-weight:400;margin-top:3px';
  const summary =
    '<div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:13px;margin-bottom:14px;color:var(--colorTextSecondary)">' +
    esc(config.source) +
    '<span>截至 ' +
    esc(today) +
    '</span></div>';
  const extra = unassigned
    ? '<div style="margin-top:10px;color:var(--colorTextSecondary)">' +
      unassigned +
      ' 条记录缺少关联信息或组织不一致，未计入汇总。</div>'
    : '';
  const heading = (record: Obj, axis: Obj) =>
    '<div>' + esc(record[axis.name]) + '</div><div style="' + sub + '">' + esc(record[axis.code]) + '</div>';
  const blocks: string[] = [];
  const links: string[] = [];
  const cellText = (v: any) => {
    const text = str(v).replace(/[\r\n\t\u0000-\u001F]/g, ' ');
    return '"' + (/^[=+\-@＝＋－＠]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
  };
  const axisText = (r: Obj, axis: Obj) => str(r[axis.name]) + ' (' + str(r[axis.code]) + ')';
  const base =
    'border:1px solid var(--colorBorderSecondary,#e5e7eb);padding:10px 14px;white-space:nowrap;vertical-align:middle;';
  const head = base + 'font-weight:500;background:var(--colorFillAlter,#f7f9fc);';
  const sorted = (items: Map<string, Obj>, axis: Obj) =>
    [...items].sort((a, b) =>
      str(a[1][axis.code]).localeCompare(str(b[1][axis.code]), 'zh', { numeric: true }),
    );
  for (const group of groups.values()) {
    const objects = sorted(group.items, config.row),
      persons = sorted(group.people, config.col);
    if (objects.length * persons.length > 20000) {
      blocks.push(message('矩阵单元格过多，请通过来源列表检索。'));
      continue;
    }
    const csv: string[] = [];
    if (config.download)
      csv.push([config.axis, ...persons.map(([, who]) => axisText(who, config.col))].map(cellText).join(','));
    const header =
      '<div style="display:flex;align-items:center;gap:16px;margin:8px 0 12px"><strong>' +
      esc(group.name) +
      '</strong><span>' +
      objects.length +
      ' ' +
      esc(config.unit) +
      esc(config.axis) +
      ' · ' +
      persons.length +
      ' 名人员</span></div>';
    let html =
      '<div style="overflow:auto;max-height:60vh;border-radius:6px"><table aria-label="' +
      esc(config.title) +
      '" style="border-collapse:separate;border-spacing:0;width:100%;margin:0;text-align:center"><thead style="position:sticky;top:0;z-index:2;background:var(--colorBgContainer,#fff)"><tr><th scope="col" style="' +
      head +
      'text-align:left;min-width:184px">' +
      esc(config.axis) +
      ' / 人员</th>';
    for (const [, who] of persons)
      html +=
        '<th scope="col" style="' +
        head +
        'min-width:116px;text-align:center">' +
        heading(who, config.col) +
        '</th>';
    html += '</tr></thead><tbody>';
    for (const [i, obj] of objects) {
      const cells: string[] = [];
      if (config.download) cells.push(axisText(obj, config.row));
      html +=
        '<tr><th scope="row" style="' +
        base +
        'text-align:left;position:sticky;left:0;background:var(--colorBgContainer,#fff);font-weight:500">' +
        heading(obj, config.row) +
        '</th>';
      for (const [p, who] of persons) {
        const r = group.latest.get(pair(i, p));
        let index = 0;
        let cell = pill(0),
          tooltip = '暂无对应记录';
        if (r) {
          const start = date(r[config.start]),
            end = date(r[config.end]);
          const why =
            r[config.approval] !== config.reviewed
              ? str(r[config.approval]) || '待审核'
              : r[config.status] !== config.active
                ? str(r[config.status]) || '未启用'
                : !test(who, config.col) || !test(obj, config.row)
                  ? '关联资料不可用'
                  : !validDay(start) || !validDay(end) || start > end
                    ? '日期未完善'
                    : today < start
                      ? '未生效'
                      : today > end
                        ? '已过期'
                        : '';
          const level = why ? 0 : Math.max(0, config.levels.indexOf(r[config.value]));
          index = level;
          tooltip = [r[config.code], why || config.active, start + ' 至 ' + end].join(' · ');
          cell = pill(level);
          if (config.href && /^[a-zA-Z0-9_-]+$/.test(str(r.id)))
            cell =
              '<a href="' +
              esc(config.href) +
              esc(r.id) +
              '" title="' +
              esc(tooltip) +
              '" style="text-decoration:none">' +
              cell +
              '</a>';
        }
        if (config.download) cells.push(config.levels[index]);
        else
          html += '<td style="' + base + 'text-align:center" title="' + esc(tooltip) + '">' + cell + '</td>';
      }
      html += '</tr>';
      if (config.download) csv.push(cells.map(cellText).join(','));
    }
    if (config.download) {
      const filename = [config.title, group.name, today]
        .filter(Boolean)
        .join('_')
        .replace(/[\\/:*?"<>|]/g, '_');
      const uri = encodeURIComponent('\ufeff' + csv.join('\r\n')).replace(/'/g, '%27');
      links.push(
        '<a style="white-space:nowrap" download="' +
          esc(filename) +
          '.csv" href="data:text/csv;charset=utf-8,' +
          uri +
          '">导出' +
          esc(groups.size > 1 ? group.name : '') +
          '矩阵 CSV</a>',
      );
    } else blocks.push(header + html + '</tbody></table></div>');
  }
  if (config.download)
    return links.length
      ? '<div style="margin-top:12px;display:flex;justify-content:flex-end;gap:12px">' +
          links.join('') +
          '</div>'
      : '';
  return summary + (blocks.length ? blocks.join('') : message(config.empty)) + extra + footer;
}

/** 矩阵只读取声明的列。不允许把自定义请求、原始标记或外部脚本塞入蓝图。 */
export async function matrixBlock(
  ctx: Context,
  item: Obj,
  collection: string,
  action: Obj,
  page: string,
  link: string,
) {
  checkKeys(
    item,
    'table action title axis unit source empty row col group code time start end approval reviewed status active value levels reviewedAxes',
    '矩阵',
  );
  const m = await ctx.api.collection(collection);
  const names = new Set<string>(['id']);
  const config: Obj = { limit: 5001 };
  function leaf(model: Obj, name: string, prefix = '', types?: string[]) {
    const f = field(model, ident(name));
    ensure(
      !f.target &&
        f.uiSchema?.['x-display'] !== 'hidden' &&
        (types ?? ['input', 'integer', 'sequence', 'sequencev2', 'select']).includes(f.interface),
      '矩阵字段无效 ' + name,
    );
    names.add(prefix + name);
    return f;
  }
  for (const k of ['title', 'axis', 'unit', 'source', 'empty']) config[k] = label(item[k]);
  for (const k of ['code', 'time', 'start', 'end', 'approval', 'status', 'value']) {
    const types =
      k === 'time'
        ? ['createdAt', 'updatedAt', 'datetime', 'datetimeNoTz']
        : ['start', 'end'].includes(k)
          ? ['date', 'datetime', 'datetimeNoTz']
          : k === 'code'
            ? undefined
            : ['select'];
    leaf(m, item[k], '', types);
    config[k] = item[k];
  }
  const choice = (f: Obj, value: string) => {
    ensure(
      f.uiSchema?.enum?.some((v: Obj) => v.value === value),
      '矩阵选项不存在 ' + f.name,
    );
    return label(value);
  };
  config.reviewed = choice(field(m, item.approval), item.reviewed);
  config.active = choice(field(m, item.status), item.active);
  ensure(
    Array.isArray(item.levels) && item.levels.length === 3 && new Set(item.levels).size === 3,
    '矩阵需要从低到高的三个状态',
  );
  config.levels = item.levels.map((v: string) => choice(field(m, item.value), v));
  ensure(item.reviewedAxes === undefined || typeof item.reviewedAxes === 'boolean', '坐标筛选需要布尔值');
  config.reviewedAxes = item.reviewedAxes === true;
  if (item.group) {
    checkKeys(item.group, 'relation label', '矩阵分组');
    const group = field(m, item.group.relation);
    ensure(group.type === 'belongsTo', '分组应为多对一');
    const model = await ctx.api.collection(group.target);
    names.add(group.name + '.id');
    leaf(model, item.group.label, group.name + '.');
    config.group = { relation: group.name, label: item.group.label };
  }
  for (const k of ['row', 'col']) {
    const axis = item[k];
    checkKeys(axis, 'relation code name org conditions', '矩阵维度');
    const rel = field(m, axis.relation);
    ensure(rel.type === 'belongsTo' && rel.interface === 'm2o', '矩阵维度应为多对一');
    guardModel(ctx.api.target, rel.target);
    const target = await ctx.api.collection(rel.target);
    const prefix = rel.name + '.';
    names.add(prefix + 'id');
    for (const key of ['code', 'name']) leaf(target, axis[key], prefix);
    if (axis.org) {
      const org = field(target, axis.org);
      ensure(
        item.group && org.type === 'belongsTo' && org.target === field(m, item.group.relation).target,
        '矩阵分组关联目标不同',
      );
      names.add(prefix + org.name + '.id');
    }
    const conditions = axis.conditions ?? [];
    ensure(Array.isArray(conditions), '矩阵条件需为数组');
    for (const rule of conditions) {
      checkKeys(rule, 'field eq ne', '维度条件');
      ensure((rule.eq !== undefined) !== (rule.ne !== undefined), '条件必须且只能有一个操作符');
      const f = leaf(target, rule.field, prefix, ['select']);
      choice(f, rule.eq ?? rule.ne);
    }
    config[k] = { relation: rel.name, code: axis.code, name: axis.name, org: axis.org, conditions };
  }
  const path = new URL(ctx.api.target.url).pathname.replace(/\/+$/, '');
  ensure(/^[/a-zA-Z0-9_%-]*$/.test(path), '应用路径不支持站内详情链接');
  config.href =
    path + '/admin/' + ident(page) + '/popups/' + uid(action) + '/popups/' + ident(link) + '/filterbytk/';
  action['x-component-props'].type = 'primary';
  const refresh = node('Action', {
    title: '刷新',
    'x-action': 'refresh',
    'x-align': 'right',
    'x-use-component-props': 'useRefreshActionProps',
    'x-toolbar': 'ActionSchemaToolbar',
    'x-settings': 'actionSettings:refresh',
    'x-component-props': { icon: 'ReloadOutlined' },
  });
  const expression = '{{ (' + matrixContent.toString() + ')($self.value,' + JSON.stringify(config) + ') }}';
  // 导出入口单独校验 export 动作，只有已加载完整矩阵时才生成本地文件链接。
  const download =
    '{{ (' +
    matrixContent.toString() +
    ')($form.query(/\\.list$/).get("value"),' +
    JSON.stringify({ ...config, download: true }) +
    ') }}';
  // 1.7 List.Decorator 在请求完成后给名称为 list 的数组字段赋值。计算只依赖该字段。
  return node(
    'CardItem',
    {
      'x-acl-action': collection + ':list',
      'x-decorator': 'List.Decorator',
      'x-use-decorator-props': 'useListBlockDecoratorProps',
      'x-decorator-props': {
        collection,
        dataSource: 'main',
        readPretty: true,
        action: 'list',
        params: { pageSize: config.limit, sort: ['-' + config.time, '-id'], fields: [...names], appends: [] },
        runWhenParamsChanged: true,
        rowKey: 'id',
      },
      'x-component-props': { size: 'small' },
      'x-toolbar': 'BlockSchemaToolbar',
      'x-settings': 'blockSettings:list',
    },
    {
      ['bar_' + uid(action)]: node(
        'ActionBar',
        {
          'x-initializer': 'list:configureActions',
          'x-component-props': { style: { marginBottom: '12px' } },
        },
        { ['source_' + uid(action)]: action, refresh },
      ),
      list: node('Markdown.Void', {
        type: 'array',
        'x-read-pretty': true,
        'x-component-props': { content: expression },
      }),
      ...(enabled(ctx.plugins, 'action-export-pro')
        ? {
            ['download_' + uid(action)]: node('Markdown.Void', {
              'x-decorator': 'ACLActionProvider',
              'x-acl-action': collection + ':export',
              'x-read-pretty': true,
              'x-component-props': { content: download },
            }),
          }
        : {}),
    },
  );
}
