import { type Obj, ensure, ident } from './config.js';
import { actionNodes, actionType, tableDefaults } from './tree.js';

export type Missing = { kind: 'field' | 'button' | 'setting'; section: string; item: string; reason: string };
const aliases: Record<string, string> = {
  ...Object.fromEntries(tableDefaults.map((k) => [k, k])),
  edit: 'update',
  import: 'importXlsx',
  筛选: 'filter',
  方案筛选: 'formulaBlock',
  列设置: 'columnSettings',
  字段排序: 'defaultColumnOrder',
  刷新: 'refresh',
  新增: 'create',
  编辑: 'update',
  工艺文件: 'processDocuments',
  工序派工: 'operationDispatch',
  派工单汇报: 'dispatchReport',
  导入: 'importXlsx',
  导出: 'export',
};
function buttonKey(k: string) {
  return Object.hasOwn(aliases, k) ? aliases[k] : k;
}
export function omit(
  report: Missing[],
  kind: Missing['kind'],
  section: string,
  item: string,
  reason: string,
) {
  if (kind === 'button') {
    const existing = report.find((v) => v.kind === 'button' && buttonKey(v.item) === buttonKey(item));
    if (existing) {
      if (existing.section === '工具栏' && section !== '工具栏')
        Object.assign(existing, { section, item, reason });
      return;
    }
  }
  if (!report.some((v) => v.kind === kind && v.section === section && v.item === item))
    report.push({ kind, section, item, reason });
}
export function placement(value?: string) {
  ensure(value === undefined || value === 'advanced' || value === 'form', '筛选位置应为 advanced 或 form');
  return value ?? 'advanced';
}
export function enabled(plugins: string[], name: string) {
  return plugins.some((s) => s === name || s.endsWith('/plugin-' + name));
}
export function useTitle(f: Obj) {
  const title = f.uiSchema?.title;
  return typeof title === 'string' && title.trim() && title.length <= 160 && !/[{}\r\n]/.test(title);
}
export function supported(f: Obj) {
  return (
    ['input', 'textarea', 'integer', 'decimal', 'select'].includes(f.interface) &&
    !f.primaryKey &&
    !f.autoIncrement &&
    !f.uiSchema?.['x-read-pretty'] &&
    f.uiSchema?.['x-display'] !== 'hidden'
  );
}
export function available(m: Obj, key: string, report: Missing[], section: string) {
  if (typeof key === 'string' && key.includes('.')) {
    key.split('.').forEach((k) => ident(k, '字段'));
    omit(report, 'field', section, key, '此命令不支持关联路径，列表关联字段请用 table configure');
    return false;
  }
  ident(key, '字段');
  const f = m.fields.find((v: Obj) => v.name === key);
  const reason = !f
    ? '字段不存在'
    : !supported(f)
      ? '字段类型或显示方式未适配'
      : !useTitle(f)
        ? '字段没有可用的纯文本标题'
        : '';
  if (reason) omit(report, 'field', section, key, reason);
  return !reason;
}
export function optionalButton(report: Missing[], plugins: string[], kind: string, section: string) {
  if (!['import', 'export'].includes(kind) || enabled(plugins, 'action-' + kind + '-pro')) return true;
  omit(report, 'button', section, kind, '对应 Pro 插件未启用');
  return false;
}
export function reportButtons(report: Missing[], requested: unknown, block?: Obj) {
  if (requested === undefined) return;
  ensure(
    Array.isArray(requested) && requested.every((k) => typeof k === 'string' && k.trim()),
    'buttons 应为按钮名称列表',
  );
  const nodes = block ? actionNodes(block) : [];
  const existing = nodes.map(actionType);
  for (const k of requested) {
    const key = buttonKey(k);
    if (!existing.includes(key) && !nodes.some((n) => n.title === k))
      omit(report, 'button', '工具栏', k, '未找到可用的按钮或实现');
  }
}
