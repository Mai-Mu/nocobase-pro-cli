import { ensure, ident, type Obj } from './config.js';
import type { Api } from './http.js';
import { field, guardModel } from './tree.js';
import { enabled } from './policy.js';
import { label } from './factory.js';

export function allows(obj: Obj, names: string) {
  const valid = new Set(names.split(' '));
  ensure(obj && typeof obj === 'object' && !Array.isArray(obj), '需要 JSON 对象');
  for (const key of Object.keys(obj)) ensure(valid.has(key), '包含不支持的配置键 ' + key);
}

const prefix = 'name type interface uiSchema';
const columns = 'name type interface uiSchema trim allowNull precision scale length defaultValue unique';
const locked = ['id', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt'];
const platform = ['o_orgs', 'departments', 'o_posts', 'users'];

function sequence(f: Obj) {
  allows(f, prefix + ' patterns');
  ensure(
    f.type === 'sequence' && Array.isArray(f.patterns) && f.patterns.length >= 1 && f.patterns.length <= 12,
    '编号分段无效',
  );
  let serials = 0;
  for (const part of f.patterns) {
    allows(part, 'type options');
    const v = part.options;
    if (part.type === 'string') {
      allows(v, 'value');
      ensure(typeof v.value === 'string' && /^[^{}\x00-\x1f]{1,32}$/.test(v.value), '常量分段无效');
    } else if (part.type === 'date') {
      allows(v, 'format');
      ensure(['YYYY', 'YY', 'YYYYMM', 'YYYYMMDD'].includes(v.format), '不支持的编号日期格式');
    } else {
      allows(v, 'base cycle start digits');
      ensure(
        part.type === 'integer' &&
          v.base === 10 &&
          Number.isSafeInteger(v.start) &&
          v.start >= 0 &&
          Number.isInteger(v.digits) &&
          v.digits > 0 &&
          v.digits <= 12 &&
          [undefined, '0 0 1 1 *', '0 0 1 * *', '0 0 * * *'].includes(v.cycle),
        '流水编号仅支持十进制及年、月、日周期',
      );
      serials++;
    }
  }
  ensure(serials === 1, '编号必须有一段流水号');
}
function relation(f: Obj, creating: boolean) {
  const many = f.interface === 'o2m';
  const actor = ['createdBy', 'updatedBy'].includes(f.interface);
  allows(f, prefix + ' target foreignKey targetKey constraints' + (many ? ' sourceKey reverseOf' : ''));
  const ui = f.uiSchema,
    props = ui['x-component-props'];
  const foreign = ident(f.foreignKey, '关联外键');
  ident(f.target, '关联目标');
  ensure(
    !locked.includes(foreign) &&
      foreign !== f.name &&
      f.targetKey === 'id' &&
      f.constraints === false &&
      ui['x-component'] === 'AssociationField' &&
      props?.multiple === many &&
      props.fieldNames?.value === 'id',
    '关联必须使用 id、有效外键及 AssociationField',
  );
  ident(props.fieldNames.label, '关联显示字段');
  if (many) {
    ensure(
      !creating && f.type === 'hasMany' && f.sourceKey === 'id',
      '请先创建主表和子表，再从主表用 field add 关联已有外键',
    );
    ident(f.reverseOf, '子表的多对一字段 reverseOf');
  } else {
    ensure(creating && f.type === 'belongsTo', '仅新表可声明多对一字段');
    if (actor)
      ensure(
        f.target === 'users' &&
          f.name === f.interface &&
          f.foreignKey === f.name + 'Id' &&
          !!ui['x-read-pretty'],
        '审计用户关联无效',
      );
  }
}
export function fieldInput(f: Obj, creating = false) {
  ident(f.name, '字段标识');
  label(f.uiSchema?.title);
  allows(f.uiSchema, 'type title x-component required x-read-pretty x-component-props x-validator enum');
  ensure(!JSON.stringify(f).includes('{{'), '不接受动态表达式');
  if (locked.includes(f.name))
    ensure(
      creating && (f.name === 'id' ? f.interface === 'integer' : f.name === f.interface),
      '不允许覆盖系统字段 ' + f.name,
    );
  if (['m2o', 'o2m', 'createdBy', 'updatedBy'].includes(f.interface)) return relation(f, creating);
  if (f.interface === 'json') {
    allows(f, prefix);
    ensure(
      creating &&
        f.type === 'json' &&
        f.uiSchema.type === 'object' &&
        f.uiSchema['x-component'] === 'Input.JSON',
      '仅新表可使用标准 JSON 字段',
    );
    return;
  }
  if (f.interface === 'm2m') {
    allows(f, prefix + ' target foreignKey otherKey sourceKey targetKey constraints through');
    const props = f.uiSchema['x-component-props'];
    for (const k of ['target', 'foreignKey', 'otherKey', 'through']) ident(f[k], k);
    ensure(
      creating &&
        f.type === 'belongsToMany' &&
        f.constraints === false &&
        f.sourceKey === 'id' &&
        f.targetKey === 'id' &&
        f.otherKey !== f.foreignKey &&
        ![f.foreignKey, f.otherKey].some((k) => locked.includes(k)) &&
        f.uiSchema.type === 'array' &&
        f.uiSchema['x-component'] === 'AssociationField' &&
        props?.multiple === true &&
        props.fieldNames?.value === 'id',
      '仅支持新表使用独立中间表和两个不同外键的多对多关联',
    );
    ident(props.fieldNames.label, '关联显示字段');
    return;
  }
  if (f.interface === 'sequence') {
    ensure(creating, '仅新表可新增自动编号');
    return sequence(f);
  }
  if (f.interface === 'attachment') {
    allows(f, prefix + ' target foreignKey sourceKey targetKey through otherKey');
    ensure(
      creating &&
        f.type === 'belongsToMany' &&
        f.target === 'attachments' &&
        f.sourceKey === 'id' &&
        f.targetKey === 'id' &&
        f.foreignKey === 'recordId' &&
        f.otherKey === 'attachmentId' &&
        f.uiSchema['x-component'] === 'Upload.Attachment',
      '仅支持新表的标准附件关联',
    );
    ident(f.through, '附件中间表');
    return;
  }
  if (f.name === 'id') {
    allows(f, columns + ' primaryKey autoIncrement field');
    ensure(
      f.primaryKey === true &&
        f.autoIncrement === true &&
        ['bigInt', 'integer'].includes(f.type) &&
        (!f.field || f.field === f.name),
      '需要自增整数 id',
    );
    return;
  }
  if (['createdAt', 'updatedAt'].includes(f.interface)) {
    allows(f, prefix + ' field');
    ensure(
      creating && f.name === f.interface && f.type === 'date' && (!f.field || f.field === f.name),
      '审计时间字段无效',
    );
    return;
  }
  allows(f, f.interface === 'datetime' ? columns + ' timezone' : columns);
  const types: Record<string, string[]> = {
    input: ['string'],
    select: ['string'],
    integer: ['integer', 'bigInt'],
    decimal: ['decimal'],
    textarea: ['text'],
    date: ['dateOnly'],
    datetime: ['date'],
  };
  ensure(
    Object.hasOwn(types, f.interface) && types[f.interface].includes(f.type),
    '不支持的字段定义 ' + f.name,
  );
  if (f.interface === 'select') {
    const options = f.uiSchema.enum;
    ensure(
      Array.isArray(options) &&
        options.length &&
        options.every(
          (v: Obj) => typeof v.value === 'string' && v.value && typeof v.label === 'string' && v.label,
        ) &&
        new Set(options.map((v: Obj) => v.value)).size === options.length,
      '单选需要有效的选项 ' + f.name,
    );
    ensure(
      f.defaultValue === undefined || options.some((v: Obj) => v.value === f.defaultValue),
      '默认值不在选项内 ' + f.name,
    );
  }
  if (f.interface === 'date' || f.interface === 'datetime') {
    const props = f.uiSchema['x-component-props'];
    ensure(
      f.uiSchema['x-component'] === 'DatePicker' &&
        (f.type === 'dateOnly'
          ? props?.dateOnly === true && !props.showTime
          : !props?.dateOnly && f.timezone === true && props?.utc === true),
      '日期类型与控件不一致 ' + f.name,
    );
  }
}

// 仅给主表补充与已有子表外键配对的反向关系。不接受外部指定的原始字段 key。
export async function resolveFields(
  api: Api,
  name: string,
  input: Obj,
  creating: boolean,
  current: Obj | null,
) {
  const list: Obj[] = creating ? input.fields : [input];
  const deps = new Set<string>(),
    foreignKeys = new Set<string>(),
    attachments = new Set<string>(),
    joins = new Set<string>();
  let self = false;
  for (const f of list) {
    if (f.interface === 'attachment') {
      guardModel(api.target, f.through);
      const stem = api.target.prefix + 'f_' + name.slice(api.target.prefix!.length);
      ensure(
        (f.through === stem || f.through.startsWith(stem + '_')) &&
          f.through.length <= 60 &&
          !attachments.has(f.through),
        '附件中间表须按当前表命名且不能共用 ' + stem,
      );
      attachments.add(f.through);
      continue;
    }
    if (!f.target) continue;
    if (f.interface === 'm2m') {
      guardModel(api.target, f.target);
      guardModel(api.target, f.through);
      ensure(
        f.through.startsWith(name + '_') &&
          f.through.length <= 60 &&
          f.through !== f.target &&
          !joins.has(f.through),
        '多对多中间表须以当前表名和下划线开头且不能共用',
      );
      joins.add(f.through);
    }
    if (f.type === 'hasMany' || !platform.includes(f.target)) guardModel(api.target, f.target);
    if (f.target === name) {
      ensure(creating && f.interface === 'm2o' && f.type === 'belongsTo', '自引用仅支持新表多对一');
      self = true;
    } else deps.add(f.target);
    if (f.type === 'belongsTo') {
      const existing = list.find((v) => v.name === f.foreignKey);
      ensure(
        !foreignKeys.has(f.foreignKey) && (!existing || ['bigInt', 'integer'].includes(existing.type)),
        '外键重复或与其他字段冲突 ' + f.foreignKey,
      );
      foreignKeys.add(f.foreignKey);
    }
  }
  const needSequence = list.some((f) => f.interface === 'sequence');
  if (needSequence || attachments.size) {
    const plugins = await api.plugins();
    if (needSequence) ensure(enabled(plugins, 'field-sequence'), '实例未启用自动编号插件');
    if (attachments.size) ensure(enabled(plugins, 'file-manager'), '实例未启用文件管理插件');
  }
  if (!deps.size && !attachments.size && !joins.size && !self) return input;
  const names = [...deps, ...attachments, ...joins];
  ensure(!names.includes(name) && names.length === new Set(names).size, '中间表与关联目标重名');
  const rows = names.length
    ? await api.request('collections:list', {
        filter: { name: { $in: names } },
        paginate: false,
        appends: ['fields'],
      })
    : [];
  ensure(
    Array.isArray(rows) &&
      rows.every((m) => names.includes(m.name)) &&
      new Set(rows.map((m) => m.name)).size === rows.length,
    '关联目标返回不完整',
  );
  for (const t of [...attachments, ...joins])
    ensure(
      !rows.some((m: Obj) => m.name === t) ||
        current?.fields.some(
          (f: Obj) =>
            f.through === t &&
            list.some((v) => v.name === f.name && v.through === t && v.target === f.target),
        ),
      '中间表名已被占用 ' + t,
    );
  for (const f of list) {
    if (!f.target || f.interface === 'attachment') continue;
    const target = f.target === name ? input : rows.find((m: Obj) => m.name === f.target);
    ensure(Array.isArray(target?.fields), '缺少关联目标或无权读取 ' + f.target);
    const pk = field(target, 'id');
    ensure(pk.primaryKey && ['integer', 'bigInt'].includes(pk.type), '关联目标需要整数 id 主键 ' + f.target);
    const display = f.uiSchema['x-component-props'].fieldNames.label;
    ensure(
      target.fields.some((v: Obj) => v.name === display && !v.target),
      '未找到关联显示字段 ' + f.target + '.' + display,
    );
    if (f.type === 'hasMany') {
      ensure(current && field(current, 'id').primaryKey, '主表不存在或缺少 id');
      const child = field(target, f.reverseOf);
      const original = current.fields.find((v: Obj) => v.name === f.name);
      const paired = original
        ? original.key && child.reverseKey === original.key && original.reverseKey === child.key
        : !child.reverseKey;
      ensure(
        child.key &&
          child.type === 'belongsTo' &&
          child.target === name &&
          child.targetKey === 'id' &&
          child.foreignKey === f.foreignKey &&
          child.constraints === false &&
          paired,
        '反向关联目标、外键不匹配或已配对',
      );
      const { reverseOf, ...body } = f;
      return { ...body, reverseKey: child.key };
    }
  }
  return input;
}

export function sameField(actual: Obj, desired: Obj, matches: (a: Obj, b: Obj) => boolean) {
  if (desired.interface !== 'sequence') return matches(actual, desired);
  const { patterns, ...rest } = desired;
  return (
    matches(actual, rest) &&
    Array.isArray(actual.patterns) &&
    actual.patterns.length === patterns.length &&
    patterns.every((p: Obj, i: number) => matches(actual.patterns[i], p))
  );
}
