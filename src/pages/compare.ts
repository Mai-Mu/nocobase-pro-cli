import { type Obj, stable } from '../config.js';
import { clean, uid, walk, entries } from '../tree.js';

// 只报告记录涉及的路径和节点类型。差异摘要不包含字段值、表达式和业务内容。
// 整页指纹仍是冲突与恢复的判断依据，历史记录不会被诊断过程修改。
export function diagnoseChanges(steps: Obj[], root: Obj) {
  const live = new Map(walk(clean(root)).map((n) => [uid(n), n]));
  const changes: Obj[] = [];
  let total = 0;
  const report = (n: Obj, kind: string, path?: string) => {
    total++;
    if (changes.length >= 80) return;
    const type = n['x-component'];
    changes.push({
      id: uid(n),
      type: typeof type === 'string' && /^[\w.:-]+$/.test(type) ? type : undefined,
      kind,
      path,
    });
  };
  function compare(n: Obj, a: any, b: any, path: string, subset = false) {
    if (stable(a) === stable(b)) return;
    if (
      a &&
      b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      !Array.isArray(a) &&
      !Array.isArray(b) &&
      path.split('.').length < 7
    ) {
      for (const k of new Set([...Object.keys(a), ...(subset ? [] : Object.keys(b))]))
        compare(n, a[k], b[k], (path ? path + '.' : '') + (/^[\w$-]{1,64}$/.test(k) ? k : '…'));
    } else report(n, a === undefined ? 'added' : b === undefined ? 'removed' : 'changed', path);
  }
  for (const step of steps) {
    if (step.kind === 'patch') {
      const n = live.get(step.id);
      if (!n) report({ 'x-uid': step.id }, 'missing');
      else compare(n, step.data, n, '', true);
    }
    if (step.kind !== 'insert') continue;
    for (const item of walk(clean(step.data))) {
      const actual = live.get(uid(item));
      if (!actual) {
        report(item, 'missing');
        continue;
      }
      const { properties: a, ...left } = item,
        { properties: b, ...right } = actual;
      compare(item, left, right, '');
      const children = (obj: Obj) => entries(obj).map(([name, c]) => [name, uid(c)]);
      if (stable(children(item)) !== stable(children(actual))) {
        report(item, 'children');
        const ids = new Set(entries(item).map(([, n]) => uid(n)));
        for (const [, n] of entries(actual)) if (!ids.has(uid(n))) report(n, 'extra');
      }
    }
  }
  return { changes, total, truncated: total > changes.length };
}
