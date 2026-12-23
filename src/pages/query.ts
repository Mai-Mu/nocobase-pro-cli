import { type Obj, ensure, ident } from '../config.js';
import type { Api } from '../http.js';
import { label } from '../factory.js';
import { field, resolver } from '../tree.js';

// 固定范围独立于可重置的筛选项。关键条件不存在时停止，避免误展示其他业务的数据。
export async function readonlyQuery(api: Api, m: Obj, scope: unknown, sort: unknown) {
  const params: Obj = {};
  if (sort !== undefined) {
    ensure(
      Array.isArray(sort) && sort.length && sort.every((v) => typeof v === 'string'),
      '排序应为本表字段数组',
    );
    const names = sort.map((v) => ident(v.replace(/^-/, '')));
    ensure(
      new Set(names).size === names.length && names.every((k) => !field(m, k).target),
      '排序应为不重复的本表普通字段',
    );
    params.sort = sort;
  }
  if (scope !== undefined) {
    ensure(Array.isArray(scope) && scope.length, '固定范围需要条件');
    const resolve = resolver(api, m);
    const conditions: Obj[] = [];
    for (const rule of scope) {
      ensure(
        rule && typeof rule.path === 'string' && Object.keys(rule).length === 2,
        '固定范围需要路径及一个条件',
      );
      const { field: f } = await resolve(rule.path);
      ensure(!f.target, '固定范围需要末级字段');
      let term: Obj;
      if (rule.notEmpty === true) term = { $notEmpty: true };
      else {
        const v = rule.eq;
        ensure(
          typeof v === 'boolean' || Number.isFinite(v) || (typeof v === 'string' && label(v)),
          '固定范围仅支持等于常量或非空',
        );
        const items = f.uiSchema?.enum;
        if (Array.isArray(items) && items.length)
          ensure(
            items.some((e: Obj) => e.value === v),
            '固定范围的值不在选项内',
          );
        term = { $eq: v };
      }
      for (const part of rule.path.split('.').reverse()) term = { [ident(part)]: term };
      conditions.push(term);
    }
    params.filter = { $and: conditions };
  }
  return params;
}

// 只在能够事先证明样例满足固定范围时创建，避免留下列表看不到的数据。
export function matchesScope(where: Obj, values: Obj): boolean {
  if (!where || typeof where !== 'object' || Array.isArray(where)) return false;
  return Object.entries(where).every(([key, term]) => {
    if (key === '$and') return Array.isArray(term) && term.every((part) => matchesScope(part, values));
    if (key === '$eq') return values === term;
    if (key === '$notEmpty') return term === true && values != null && String(values) !== '';
    return (
      !key.startsWith('$') && values != null && Object.hasOwn(values, key) && matchesScope(term, values[key])
    );
  });
}
