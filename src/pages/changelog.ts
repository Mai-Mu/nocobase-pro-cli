import { type Obj, ensure, stable } from '../config.js';
import type { Draft } from '../edit.js';
import { stableId } from '../template.cjs';
import { component, kids, uid, clean, revision } from '../tree.js';

const hidden = [{ actions: [{ operator: 'hidden' }], condition: { $and: [] }, conditionType: 'advanced' }];
const placeholder = /^日期[：:]\s*codex修改[：:]$/i;
const summaries: Record<string, string> = {
  'page create': '创建页面',
  'page build': '按蓝图新建列表页',
  'page fill': '按蓝图配置列表页',
  'block add': '添加区块',
  'block layout': '调整区块位置',
  'block remove': '移除区块',
  'table columns add': '添加表格列',
  'table columns update': '调整表格列',
  'table configure': '调整表格配置',
  'table popups': '追加行级只读关联弹窗',
  'details subtables': '调整详情子表格',
  'details current': '完善当前记录详情',
  'form fields add': '添加表单字段',
  'form layout': '调整表单布局',
  'form validation': '调整表单校验',
  'filter add': '添加筛选项',
  'filter configure': '调整筛选项',
  'filter remove': '移除筛选项',
  'action add': '添加操作按钮',
  'action configure': '调整按钮配置',
  'import configure': '调整导入设置',
  'export configure': '调整导出设置',
};

// 只接管页面级、独占一行的日志。普通说明、抽屉内 Markdown 和同名业务内容保持原样。
export function pageLog(root: Obj) {
  const grids = kids(root).filter((n) => component(n) === 'Grid');
  const matches: { grid: Obj; row: Obj; block: Obj; hidden: boolean }[] = [];
  for (const grid of grids)
    for (const row of kids(grid)) {
      if (component(row) !== 'Grid.Row' || kids(row).length !== 1) continue;
      const [col] = kids(row);
      if (component(col) !== 'Grid.Col' || kids(col).length !== 1) continue;
      const [block] = kids(col);
      if (component(block) !== 'Markdown.Void' || block['x-settings'] !== 'blockSettings:markdown') continue;
      const text = String(block['x-component-props']?.content ?? '').trim();
      const managed = uid(block) === stableId(uid(root), 'codex-log');
      const template = placeholder.test(text) || /^- 日期：\d{4}-\d{2}-\d{2}\s+codex修改：/i.test(text);
      if (!managed && !template) continue;
      const isHidden = stable(block['x-block-linkage-rules']) === stable(hidden);
      if (managed || isHidden) matches.push({ grid, row, block, hidden: isHidden });
    }
  ensure(matches.length <= 1, '存在多个修改记录区块，请先核对');
  return matches.at(0);
}

export function recordChange(d: Draft, cmd: string, note?: string) {
  const summary = (note ?? summaries[cmd] ?? '更新页面配置').trim();
  ensure(
    summary.length && summary.length <= 100 && !/[{}<>\r\n\[\]`]|:\/\//.test(summary),
    '修改说明请用 100 字以内的单行纯文本，不含链接、表达式或敏感信息',
  );
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const line = '- 日期：' + date + '　Codex修改：' + summary;
  const log = pageLog(d.root);
  if (log) {
    ensure(log.hidden, '修改记录的隐藏规则已变化，请先核对');
    const { grid, row, block } = log;
    const props = block['x-component-props'];
    ensure(typeof props?.content === 'string', '修改记录的内容格式已变化，请先核对');
    const old = props.content.trimEnd();
    const content = !old || placeholder.test(old.trim()) ? line : old + '\n' + line;
    d.patch(block, { 'x-component-props': { ...props, content } });
    d.move(row, grid);
    return;
  }
  const grid = kids(d.root)
    .filter((n) => component(n) === 'Grid')
    .at(-1);
  ensure(grid, '页面缺少可放置修改记录的页签');
  const id = (s: string) => stableId(uid(d.root), 'codex-log' + s);
  const block = {
    type: 'void',
    'x-uid': id(''),
    'x-editable': false,
    'x-settings': 'blockSettings:markdown',
    'x-component': 'Markdown.Void',
    'x-decorator': 'CardItem',
    'x-component-props': { content: line },
    'x-decorator-props': { name: 'markdown', engine: 'handlebars' },
    'x-block-linkage-rules': structuredClone(hidden),
  };
  const col = {
    type: 'void',
    'x-uid': id('-col'),
    'x-component': 'Grid.Col',
    properties: { markdown: block },
  };
  d.insert(grid, 'codex_log', {
    type: 'void',
    'x-uid': id('-row'),
    'x-component': 'Grid.Row',
    properties: { col },
  });
}

// 重跑建页命令时只忽略日期和历史说明，提交后的回读仍完整比对。
export function withoutLogText(schema: Obj) {
  const copy = clean(schema);
  const log = pageLog(copy);
  if (log) log.block['x-component-props'] = { ...log.block['x-component-props'], content: '' };
  return revision(copy);
}
