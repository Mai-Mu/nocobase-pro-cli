import type { Obj } from '../config.js';
import { component, deco, fieldName, kids, modelName, uid } from '../tree.js';

// 只取工具维护的短说明。普通 Markdown、模板、长文本和可能含凭据的行都不转发。
function changeNotes(block?: Obj) {
  const content = block?.['x-component-props']?.content;
  if (typeof content !== 'string') return [];
  return content.split(/\r?\n/).flatMap((line) => {
    const match = /^-\s*日期[：:]\s*(\d{4}-\d{2}-\d{2})\s+Codex修改[：:]\s*(.+)$/i.exec(line.trim());
    if (!match) return [];
    const [, date, note] = match;
    const sensitive =
      /[{}<>\[\]\x00-\x1f\x60]|:\/\/|@|[A-Za-z0-9_-]{32,}|1[3-9]\d{9}|密码|密钥|令牌|凭据|口令|私钥|token|secret|bearer|authorization|password|cookie|api[ _-]?key/i;
    return [{ date, note: note.length <= 100 && !sensitive.test(note) ? note : '（说明已隐藏）' }];
  });
}

const layoutBoundary = (n: Obj) =>
  [
    'table',
    'AssociationField.SubTable',
    'AssociationField.SubTableV2',
    'HighPerformanceTable',
    'Action.Container',
  ].includes(component(n)) ||
  ['FormBlockProvider', 'DetailsBlockProvider', 'PerformanceTableProvider'].includes(deco(n));

// 单元格内的独立表格、子表及弹窗均独立处理，不能将其绑定误计入外层。
function cellFields(node: Obj): Obj[] {
  if (layoutBoundary(node)) return [];
  return node['x-collection-field'] ? [node] : kids(node).flatMap(cellFields);
}

function describeTable(table: Obj, provider: Obj) {
  const rows = (section: string) =>
    kids(table)
      .flatMap((n) => (component(n) === section ? kids(n) : section === 'tbody' ? [n] : []))
      .filter((r) => component(r) === 'tr');
  const body = rows('tbody');
  const spans: Obj[] = [];
  const sections = ['thead', 'tbody', 'tfoot'];
  for (const section of sections) {
    rows(section).forEach((row, index) => {
      for (const cell of kids(row)) {
        if (!['td', 'th'].includes(component(cell))) continue;
        const props = cell['x-component-props'] ?? {};
        const rowSpan = Number(props.rowSpan ?? 1),
          colSpan = Number(props.colSpan ?? 1);
        if (Number.isInteger(rowSpan) && Number.isInteger(colSpan) && (rowSpan > 1 || colSpan > 1))
          spans.push({ cell: uid(cell), section, row: index + 1, rowSpan, colSpan });
      }
    });
  }
  const rowFields = body.map(cellFields);
  const cells = rowFields.flat();
  const fields = rowFields.flatMap((list, i) =>
    list.map((n) => {
      const { min, max } = n['x-component-props'] ?? {};
      return {
        row: i + 1,
        binding: n['x-collection-field'],
        ...(Number.isFinite(min) ? { min } : {}),
        ...(Number.isFinite(max) ? { max } : {}),
      };
    }),
  );
  // 仅静态匹配本表已绑定的字段名，不取联动原文，不执行模板。
  const footer = rows('tfoot')
    .flatMap(cellFields)
    .map((n) => {
      const names = new Set(JSON.stringify(n['x-reactions'] ?? {}).match(/[A-Za-z_]\w*/g) ?? []);
      return {
        binding: n['x-collection-field'],
        references: [
          ...new Set(cells.filter((f) => names.has(fieldName(f))).map((f) => f['x-collection-field'])),
        ],
      };
    });
  return {
    uid: uid(table),
    component: 'table',
    provider: uid(provider),
    collection: modelName(provider),
    mode:
      deco(provider) === 'DetailsBlockProvider'
        ? 'details'
        : provider['x-decorator-props']?.action === 'get'
          ? 'edit'
          : 'create',
    rowCount: body.length,
    spans,
    fields,
    footer,
  };
}

/** 只读解释表单中的固定 HTML 表格，保留真实的表单归属和查看、编辑场景。 */
export function explainLayout(schema: Obj, log?: Obj) {
  const layoutTables: Obj[] = [];
  function visit(n: Obj, owner?: Obj, tabs: string[] = []) {
    if (component(n) === 'Tabs.TabPane') {
      const title = n.title;
      const plain = typeof title === 'string' && /^[^{}<>\r\n]{1,80}$/.test(title);
      tabs = [...tabs, plain ? title : uid(n)];
    }
    if (['FormBlockProvider', 'DetailsBlockProvider'].includes(deco(n))) owner = n;
    else if (owner && component(n) === 'table') layoutTables.push({ tabs, ...describeTable(n, owner) });
    else if (layoutBoundary(n)) owner = undefined;
    for (const child of kids(n)) visit(child, owner, tabs);
  }
  visit(schema);
  return { layoutTables, changeNotes: changeNotes(log) };
}
