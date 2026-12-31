import { type Obj, ensure, ident } from '../config.js';
import type { Api } from '../http.js';
import { field, guardModel, resolver, summaryField, required } from '../tree.js';
import { label, width, count, missingRequired } from '../factory.js';
import { enabled, type Missing, omit } from '../policy.js';
import { detailHeading, detailTable } from './details.js';
import { readonlyQuery } from './query.js';
import { calculated } from './calculations.js';

export const node = (type: string, settings: Obj = {}, properties?: Obj): Obj => ({
  type: 'void',
  'x-component': type,
  ...settings,
  ...(properties ? { properties } : {}),
});
export function checkKeys(input: Obj, keys: string, what: string) {
  ensure(input && typeof input === 'object' && !Array.isArray(input), what + ' 应为对象');
  for (const k of Object.keys(input)) ensure(keys.split(' ').includes(k), what + ' 未知配置 ' + k);
}
export type Context = { api: Api; plugins: string[]; missing: Missing[] };
export type Scope = { via: string; parent: Obj };
const interfaces = [
  'input',
  'textarea',
  'integer',
  'decimal',
  'date',
  'datetime',
  'datetimeNoTz',
  'select',
  'm2o',
  'm2m',
  'json',
  'attachment',
  'sequence',
  'sequencev2',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
];
const systemFields = ['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'sequence', 'sequencev2'];

function option(f: Obj, value: unknown) {
  ensure(
    f.interface === 'select' &&
      typeof value === 'string' &&
      f.uiSchema?.enum?.some((item: Obj) => item.value === value),
    '值不属于选项 ' + f.name,
  );
  return label(value);
}

function nestedCondition(path: string, v: string) {
  let term: Obj = { $eq: v };
  for (const name of path.split('.').reverse()) term = { [ident(name)]: term };
  return term;
}

/** @ 指定当前行的正向多对一，其余为目标到当前行的多对一链。 */
export async function validateScope(api: Api, m: Obj, scope: Scope) {
  if (scope.via.startsWith('@')) {
    const rel = field(scope.parent, ident(scope.via.slice(1)));
    ensure(
      rel.type === 'belongsTo' &&
        rel.interface === 'm2o' &&
        rel.target === m.name &&
        (rel.targetKey || 'id') === 'id' &&
        field(m, 'id').primaryKey,
      '来源查看必须指定当前记录指向目标表的多对一',
    );
    return { $and: [nestedCondition('id', '{{$nPopupRecord.' + ident(rel.foreignKey) + '}}')] };
  }
  const parts = scope.via.split('.');
  ensure(parts.length >= 1 && parts.length <= 2, '行弹窗支持一至两层多对一');
  let current = m;
  for (const key of parts) {
    const rel = field(current, key);
    ensure(
      rel.type === 'belongsTo' && rel.interface === 'm2o' && (rel.targetKey || 'id') === 'id',
      '行弹窗要有到来源记录的多对一关系',
    );
    guardModel(api.target, rel.target);
    current = await api.collection(rel.target);
  }
  ensure(current.name === scope.parent.name && field(current, 'id').primaryKey, '行弹窗不是当前来源表');
  return { $and: [nestedCondition(scope.via + '.id', '{{$nPopupRecord.id}}')] };
}

/** 由可配置的已知字段生成单向表单联动，不接受蓝图里的代码或任意表达式。 */
async function reaction(api: Api, m: Obj, f: Obj, spec: Obj, inside: boolean) {
  const dependency = spec.copy ?? spec.count ?? spec.map?.source;
  const [base, ...path] = String(dependency).split('.');
  const input = field(m, base);
  const pathExpr = (inside ? '$self.record' : '$form.values') + '[' + JSON.stringify(base) + ']';
  let value = pathExpr;
  if (spec.count) {
    ensure(
      input.type === 'hasMany' && path.length <= 1 && f.interface === 'integer',
      '计数需要一对多和整数字段',
    );
    if (path.length) {
      const member = (await resolver(api, m)(dependency, true)).field;
      ensure(
        !member.target &&
          ['input', 'textarea', 'select'].includes(member.interface) &&
          member.uiSchema?.['x-display'] !== 'hidden',
        '计数需指定明细中的可见文本或单选',
      );
    }
    value =
      '(' +
      value +
      ' || [])' +
      (path.length ? '.filter(item => String(item?.[' + JSON.stringify(path[0]) + '] ?? "").trim())' : '') +
      '.length';
  } else if (spec.map) {
    checkKeys(spec.map, 'source values', '枚举联动');
    ensure(
      !path.length && input.interface === 'select' && f.interface === 'select',
      '枚举联动仅支持本表单选',
    );
    const map = Object.fromEntries(
      Object.entries(spec.map.values).map(([from, to]) => [option(input, from), option(f, to)]),
    );
    ensure(
      input.uiSchema.enum.every((v: Obj) => Object.hasOwn(map, v.value)),
      '缺少枚举映射',
    );
    value = '(' + JSON.stringify(map) + ')[' + value + ']';
  } else {
    ensure(input.type === 'belongsTo' && path.length > 0 && path.length <= 2, '带入字段需要多对一来源');
    const leaf = (await resolver(api, m)(dependency)).field;
    ensure(
      !leaf.target &&
        leaf.uiSchema?.['x-display'] !== 'hidden' &&
        !['password', 'token'].includes(leaf.interface) &&
        !f.target &&
        !systemFields.includes(f.interface),
      '带入目标或来源字段不支持',
    );
    ensure(interfaces.includes(leaf.interface), '带入来源类型未适配');
    for (const key of path) value += '?.[' + JSON.stringify(key) + ']';
  }
  const changed =
    (inside ? '$self' : '$form') +
    '.query(' +
    JSON.stringify(inside ? '.' + base : base) +
    ').get("modified")';
  const when = spec.copy
    ? '{{ ($deps[0] != null && $deps[0] !== "" && ($self.value == null || $self.value === "")) || ' +
      changed +
      ' }}'
    : spec.count
      ? '{{ Array.isArray($deps[0]) }}'
      : '{{ $deps[0] != null }}';
  return {
    dependencies: [(inside ? '.' : '') + base],
    when,
    fulfill: { state: { value: '{{ ' + value + ' }}' } },
  };
}

async function control(
  ctx: Context,
  m: Obj,
  spec: Obj,
  mode: string,
  line: boolean,
  scope?: Scope,
  header = m,
) {
  checkKeys(
    spec,
    'path title width required locked initial copy count map where scopedWhere dependsOn visibleWhen range month placeholder lockWhenParent yearField notBefore requiredWhen index inherit lockIfCopied calculate',
    '表单字段',
  );
  const key = ident(spec.path, '表单字段');
  const f = m.fields.find((it: Obj) => it.name === key);
  const skip = (reason: string) => {
    omit(ctx.missing, 'field', m.name + (line ? ' 明细' : ' 表单'), key, reason);
    return undefined;
  };
  if (!f) return skip('字段不存在');
  if (
    !interfaces.includes(f.interface) ||
    f.primaryKey ||
    f.autoIncrement ||
    f.uiSchema?.['x-display'] === 'hidden'
  )
    return skip('字段类型或显示方式未适配');
  if (f.interface === 'attachment' && !enabled(ctx.plugins, 'file-manager')) return skip('缺少附件插件');
  for (const flag of ['locked', 'required', 'month', 'index'])
    ensure(spec[flag] === undefined || typeof spec[flag] === 'boolean', flag + ' 需要布尔值');
  const view = mode === 'view',
    create = mode === 'create',
    linked = scope?.via === key;
  if (spec.calculate)
    ensure(
      !spec.copy &&
        !spec.initial &&
        !spec.count &&
        !spec.map &&
        !spec.index &&
        !f.target &&
        !systemFields.includes(f.interface),
      '计算字段不能同时带入、预填或写入系统和关联字段',
    );
  const title = label(spec.title ?? f.uiSchema?.title);
  const props: Obj = {};
  const many = f.type === 'belongsToMany' && f.interface === 'm2m';
  if (many) {
    guardModel(ctx.api.target, f.target);
    ensure(!line && !spec.inherit && (f.targetKey || 'id') === 'id', '多对多选择仅支持单头和 id 键');
  }
  const isRelation = f.type === 'belongsTo' || many;
  const isFiles = f.interface === 'attachment';
  const via = spec.lockWhenParent && field(m, ident(spec.lockWhenParent));
  const inherited = scope && spec.inherit && field(scope.parent, ident(spec.inherit));
  if (inherited)
    ensure(
      isRelation && inherited.type === 'belongsTo' && inherited.target === f.target && !linked,
      '来源单据的关联字段不一致',
    );
  const readonly =
    view ||
    systemFields.includes(f.interface) ||
    spec.locked ||
    !!spec.calculate ||
    f.interface === 'json' ||
    f.uiSchema?.['x-read-pretty'] ||
    linked ||
    !!spec.count ||
    !!spec.map ||
    !!spec.index ||
    (via && scope?.via === via.name);
  const schema = node('CollectionField', {
    type:
      isFiles || many
        ? 'array'
        : isRelation || f.interface === 'json'
          ? 'object'
          : ['integer', 'decimal'].includes(f.interface)
            ? 'number'
            : 'string',
    title,
    'x-collection-field': m.name + '.' + key,
    'x-decorator': 'FormItem',
    ...(line
      ? { 'x-decorator-props': { labelStyle: { display: 'none' } } }
      : { 'x-toolbar': 'FormItemSchemaToolbar', 'x-settings': 'fieldSettings:FormItem' }),
    ...(view ? { 'x-read-pretty': true } : readonly ? { 'x-disabled': true } : {}),
    ...(!view && !readonly && (spec.required || required(f)) ? { required: true } : {}),
    'x-component-props': props,
  });
  if (isRelation) {
    const display = ident(summaryField(f).labelField ?? 'id');
    const target = await ctx.api.collection(f.target);
    const displayField = field(target, display);
    if (displayField.target || displayField.uiSchema?.['x-display'] === 'hidden')
      return skip('缺少可用关联显示字段');
    Object.assign(props, {
      fieldNames: { value: ident(f.targetKey || 'id'), label: display },
      multiple: many,
      enableLink: false,
      allowClear: !readonly,
    });
    if (create && linked) schema.default = '{{$nParentPopupRecord}}';
    if (create && inherited) schema.default = '{{$nParentPopupRecord.' + inherited.name + '}}';
    if (!view && !readonly) {
      const filters: Obj[] = [];
      const conditions =
        scope?.via.startsWith(key + '.') && spec.scopedWhere !== undefined ? spec.scopedWhere : spec.where;
      if (conditions !== undefined) {
        ensure(Array.isArray(conditions) && conditions.length, '关联条件需要非空数组');
        for (const rule of conditions) {
          if (Object.hasOwn(rule, 'ne')) {
            checkKeys(rule, 'path ne', '排除条件');
            const not = field(target, ident(rule.path));
            filters.push({ [not.name]: { $ne: option(not, rule.ne) } });
          } else {
            const fixed = await readonlyQuery(ctx.api, target, [rule], undefined);
            filters.push(...fixed.filter.$and);
          }
        }
      }
      const constraints = spec.dependsOn ? [spec.dependsOn].flat() : [];
      const disabled: string[] = [];
      for (const condition of constraints) {
        checkKeys(condition, 'form target', '选择条件');
        const parent = field(header, ident(condition.form));
        const foreign = field(target, ident(condition.target));
        ensure(
          parent.type === 'belongsTo' &&
            (foreign.type === 'belongsTo' ||
              (foreign.type === 'belongsToMany' && foreign.interface === 'm2m')) &&
            parent.target === foreign.target &&
            (parent.targetKey || 'id') === 'id' &&
            (foreign.targetKey || 'id') === 'id',
          '选择条件必须是指向相同表的关联',
        );
        filters.push(nestedCondition(foreign.name + '.id', '{{$nForm.' + parent.name + '.id}}'));
        disabled.push('!$form.values[' + JSON.stringify(parent.name) + ']?.id');
      }
      if (disabled.length) schema['x-disabled'] = '{{ ' + disabled.join(' || ') + ' }}';
      if (scope?.via.startsWith(key + '.'))
        filters.push(nestedCondition(scope.via.slice(key.length + 1) + '.id', '{{$nParentPopupRecord.id}}'));
      if (inherited) filters.push(nestedCondition('id', '{{$nParentPopupRecord.' + inherited.name + '.id}}'));
      if (filters.length) props.service = { params: { filter: { $and: filters } } };
    }
  } else if (isFiles) {
    Object.assign(props, { multiple: true });
  } else {
    ensure(!spec.where && !spec.scopedWhere && !spec.dependsOn, '只有关联选择可配置条件');
    if (['datetime', 'datetimeNoTz', 'updatedAt', 'createdAt'].includes(f.interface))
      Object.assign(props, { showTime: true, dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss' });
    if (f.interface === 'textarea') Object.assign(props, { autoSize: { minRows: 2, maxRows: 5 } });
    if (spec.placeholder) props.placeholder = label(spec.placeholder);
    if (!view && spec.month) {
      ensure(f.interface === 'input', '年月校验需文本字段');
      props.placeholder = 'YYYY-MM';
      schema['x-validator'] = [{ pattern: '^\\d{4}-(0[1-9]|1[0-2])$', message: '请按 YYYY-MM 填写计划月份' }];
    }
    if (!view && spec.yearField) {
      const year = field(header, ident(spec.yearField));
      ensure(
        (spec.month || f.interface === 'date') && year.interface === 'integer',
        '计划年度需要整数字段和年月或日期输入',
      );
      const value = '$form.values[' + JSON.stringify(year.name) + ']';
      schema['x-validator'] =
        f.interface === 'date'
          ? '{{ (v) => v && ' +
            value +
            ' && String(v).slice(0,4)!==String(' +
            value +
            ') ? "日期应在所选年度内" : "" }}'
          : '{{ (v) => !v ? "" : !/^\\d{4}-(0[1-9]|1[0-2])$/.test(v) ? "请按 YYYY-MM 填写计划月份" : ' +
            value +
            ' && String(v).slice(0,4)!==String(' +
            value +
            ') ? "计划月份应在所选年度内" : "" }}';
    }
    if (!view && spec.notBefore) {
      const start = field(m, ident(spec.notBefore));
      ensure(
        start.name !== key && start.interface === 'date' && f.interface === 'date',
        '日期次序需指定不同的日期字段',
      );
      const value = (line ? '$self.record' : '$form.values') + '[' + JSON.stringify(start.name) + ']';
      schema['x-validator'] =
        '{{ (v) => v && ' +
        value +
        ' && String(v).slice(0,10)<String(' +
        value +
        ').slice(0,10) ? ' +
        JSON.stringify(title + '不能早于' + label(start.uiSchema?.title)) +
        ' : "" }}';
    }
    if (!view && spec.range) {
      const [min, max] = spec.range;
      ensure(
        ['integer', 'decimal'].includes(f.interface) &&
          Number.isFinite(min) &&
          Number.isFinite(max) &&
          min <= max,
        '数值范围无效',
      );
      Object.assign(props, { min, max });
      schema['x-validator'] = [{ minimum: min, maximum: max }];
    }
    if (create) {
      if (spec.initial === 'today' && f.interface === 'date') schema.default = '{{$nExactDate.todayDate}}';
      else if (spec.initial === 'year' && f.interface === 'integer')
        schema.default = '{{ new Date().getFullYear() }}';
      else if (spec.initial === 'actor' && f.interface === 'input') schema.default = '{{$user.nickname}}';
      else if (spec.initial !== undefined) schema.default = option(f, spec.initial);
      else if (f.interface === 'select' && f.defaultValue != null) schema.default = option(f, f.defaultValue);
    }
    if (!view && spec.index) {
      ensure(
        line && f.interface === 'integer' && !spec.initial && !spec.map && !spec.count && !spec.copy,
        '自动序号只支持明细整数列',
      );
      schema['x-reactions'] = { fulfill: { state: { value: '{{ $self.index + 1 }}' } } };
    }
    if (!view && (spec.copy || spec.count || spec.map)) {
      ensure(
        [spec.copy, spec.count, spec.map].filter(Boolean).length === 1 && !systemFields.includes(f.interface),
        '字段联动冲突',
      );
      schema['x-reactions'] = await reaction(ctx.api, m, f, spec, line);
    }
    if (!view && spec.calculate)
      schema['x-reactions'] = await calculated(ctx.api, m, f, spec.calculate, line);
  }
  if (!view && spec.lockIfCopied) {
    ensure(
      !line && !readonly && typeof spec.copy === 'string' && spec.copy.split('.').length === 2,
      '带入值锁定仅支持主表中的单层关联快照',
    );
    checkKeys(spec.lockIfCopied, 'field value', '带入值锁定');
    const source = field(m, ident(spec.lockIfCopied.field));
    const match = option(source, spec.lockIfCopied.value);
    const [ref, leaf] = spec.copy.split('.');
    const selected = '$form.values[' + JSON.stringify(ref) + ']';
    schema['x-disabled'] =
      '{{ $form.values[' +
      JSON.stringify(source.name) +
      ']===' +
      JSON.stringify(match) +
      ' && (!' +
      selected +
      ' || !!String(' +
      selected +
      '?.[' +
      JSON.stringify(leaf) +
      '] ?? "").trim()) }}';
  }
  if (!view && spec.requiredWhen) {
    checkKeys(spec.requiredWhen, 'field values', '条件必填');
    const dep = field(m, ident(spec.requiredWhen.field));
    const values = spec.requiredWhen.values;
    ensure(
      !readonly && !schema.required && dep.name !== key && Array.isArray(values) && values.length > 0,
      '必填条件与字段不兼容',
    );
    const choices = values.map((v) => option(dep, v));
    if (line) {
      // V2 用原始 required 判定整列表头的星号，表达式字符串会使每行看起来一律必填。
      // 逐行监听同一行的来源值，实际校验与该单元格的占位文字同步。
      const condition = JSON.stringify(choices) + '.includes($deps[0])';
      const state: Obj = { required: '{{ ' + condition + ' }}' };
      if (['integer', 'decimal', 'input', 'textarea'].includes(f.interface))
        state['componentProps.placeholder'] =
          '{{ ' + condition + ' ? "必填" : ' + JSON.stringify(props.placeholder ?? '选填') + ' }}';
      const rule = { dependencies: ['.' + dep.name], fulfill: { state } };
      schema['x-reactions'] = schema['x-reactions'] ? [schema['x-reactions'], rule] : rule;
    } else {
      schema.required =
        '{{ ' + JSON.stringify(choices) + '.includes($form.values[' + JSON.stringify(dep.name) + ']) }}';
    }
  }
  if (!view && spec.visibleWhen) {
    checkKeys(spec.visibleWhen, 'field value', '条件显示');
    const test = field(m, spec.visibleWhen.field),
      v = option(test, spec.visibleWhen.value);
    const condition = '$form.values[' + JSON.stringify(test.name) + ']===' + JSON.stringify(v);
    schema['x-visible'] = '{{ ' + condition + ' }}';
  }
  return schema;
}

const normalize = (v: any): Obj => (typeof v === 'string' ? { path: v } : v);

export async function formRows(ctx: Context, m: Obj, form: Obj, mode: string, scope?: Scope) {
  checkKeys(form, 'rows lines', '表单');
  ensure(Array.isArray(form.rows) && form.rows.length > 0, '缺少表单布局');
  const rows: Obj = {},
    used = new Set<string>();
  let blocked = false,
    editable = 0;
  const mark = (key: string) => {
    ensure(!used.has(key), '表单字段重复 ' + key);
    used.add(key);
  };
  for (const [i, group] of form.rows.entries()) {
    ensure(Array.isArray(group), '表单行应为字段数组');
    count(group.length);
    const cols: Obj = {};
    for (const [j, raw] of group.entries()) {
      const spec = normalize(raw);
      const item = await control(ctx, m, spec, mode, false, scope);
      if (!item) {
        if (spec.required) blocked = true;
        continue;
      }
      mark(spec.path);
      if (item['x-disabled'] !== true) editable++;
      cols['col' + j] = node('Grid.Col', {}, { [spec.path]: item });
    }
    if (Object.keys(cols).length) rows['row' + i] = node('Grid.Row', {}, cols);
  }
  // 快照带入关联对象的下一层显示值时，选择框也要向主数据源声明这一层。
  for (const raw of form.rows.flat()) {
    const spec = normalize(raw);
    if (mode === 'view' || !spec.copy || !used.has(spec.path)) continue;
    const [ref, sub, leaf] = spec.copy.split('.');
    if (!leaf) continue;
    for (const row of Object.values<Obj>(rows))
      for (const col of Object.values<Obj>(row.properties)) {
        const item = col.properties[ref];
        if (!item) continue;
        const service = (item['x-component-props'].service ??= {});
        const params = (service.params ??= {});
        params.appends = [...new Set([...(params.appends ?? []), sub])];
      }
  }
  for (const [i, line] of (form.lines ?? []).entries()) {
    checkKeys(line, 'path columns title required', '明细');
    ensure(line.required === undefined || typeof line.required === 'boolean', '明细必填应为布尔值');
    const rel = m.fields.find((f: Obj) => f.name === ident(line.path));
    if (!rel || rel.type !== 'hasMany' || rel.interface !== 'o2m') {
      omit(ctx.missing, 'field', m.name + ' 明细', line.path, '缺少一对多关联');
      blocked = true;
      continue;
    }
    guardModel(ctx.api.target, rel.target);
    const detail = await ctx.api.collection(rel.target);
    ensure(
      field(detail, 'id').primaryKey && (!rel.sourceKey || rel.sourceKey === 'id'),
      '明细必须使用 id 主键',
    );
    const reverse = detail.fields.find(
      (f: Obj) => f.type === 'belongsTo' && f.target === m.name && f.foreignKey === rel.foreignKey,
    );
    ensure(reverse, '明细缺少对应反向关联');
    const cols: Obj[] = [],
      names = new Set<string>();
    ensure(Array.isArray(line.columns) && line.columns.length, '明细需要列');
    for (const raw of line.columns) {
      const spec = normalize(raw);
      ensure(
        !names.has(spec.path) && ![reverse.name, rel.foreignKey].includes(spec.path),
        '明细列重复或试图修改归属',
      );
      const item = await control(ctx, detail, spec, mode, true, undefined, m);
      if (!item) {
        if (spec.required) blocked = true;
        continue;
      }
      names.add(spec.path);
      cols.push({
        path: spec.path,
        title: item.title,
        binding: item['x-collection-field'],
        width: width(spec.width ?? 150),
        item,
      });
    }
    // 实测规则可依赖版本标识。只请求计算阶段验证过的多对一版本。
    for (const raw of line.columns) {
      const rule = normalize(raw).calculate;
      if (mode === 'view' || rule?.kind !== 'measurement') continue;
      const source = cols.find((c) => c.path === rule.rule)?.item;
      ensure(source, '实测明细需要展示规则选择');
      const service = (source['x-component-props'].service ??= {});
      const params = (service.params ??= {});
      params.appends = [...new Set([...(params.appends ?? []), ident(rule.guide)])];
    }
    if (!cols.length) {
      blocked = true;
      continue;
    }
    const requiredFields = missingRequired(detail, [...names, reverse.name, rel.foreignKey]);
    if (mode !== 'view' && requiredFields.length) {
      omit(ctx.missing, 'setting', m.name + ' 明细', line.path, '缺少必填项 ' + requiredFields.join('、'));
      blocked = true;
    }
    const table = detailTable(cols);
    for (const [index, spec] of cols.entries())
      table.properties['column_' + index].properties[spec.path] = spec.item;
    const controlNode = node(
      'CollectionField',
      {
        type: 'array',
        title: label(rel.uiSchema?.title),
        'x-collection-field': m.name + '.' + line.path,
        'x-decorator': 'FormItem',
        'x-decorator-props': { showTitle: false },
        'x-toolbar': 'FormItemSchemaToolbar',
        'x-settings': 'fieldSettings:FormItem',
        ...(!line.required || mode === 'view'
          ? {}
          : {
              required: true,
              'x-validator': [
                { minItems: 1, message: '请至少添加一行' + label(line.title ?? rel.uiSchema?.title) },
              ],
            }),
        ...(mode === 'view' ? { 'x-read-pretty': true } : {}),
        'x-component-props': {
          mode: 'SubTableV2',
          multiple: true,
          nativeRender: false,
          customActionList: [],
          enableIndexColumn: !line.columns.some((column: Obj) => column.index === true),
          allowAddnew: { value: mode !== 'view' },
          allowSelectExistingRecord: false,
          allowDisassociation: mode !== 'view',
          buttonposition: 1,
        },
      },
      { table },
    );
    mark(line.path);
    editable++;
    rows['heading' + i] = detailHeading(line.title && label(line.title));
    rows['line' + i] = node('Grid.Row', {}, { col: node('Grid.Col', {}, { [line.path]: controlNode }) });
  }
  if (scope && mode === 'create' && !used.has(scope.via.split('.')[0])) blocked = true;
  if (mode === 'create') {
    const supplied = [
      ...used,
      ...m.fields
        .filter((f: Obj) => used.has(f.name) && f.type === 'belongsTo')
        .map((f: Obj) => f.foreignKey),
    ];
    const absent = missingRequired(m, supplied);
    if (absent.length) {
      omit(ctx.missing, 'setting', m.name, '新增表单', '缺少必填项 ' + absent.join('、'));
      blocked = true;
    }
  }
  if (!Object.keys(rows).length || (mode !== 'view' && (blocked || !editable))) {
    omit(
      ctx.missing,
      'button',
      m.name,
      mode === 'create' ? '新增' : mode === 'update' ? '编辑' : '查看',
      '缺少必填、可用或来源字段',
    );
    return null;
  }
  return rows;
}
