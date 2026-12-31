import { type Obj, type Opt, ensure, ident } from '../config.js';
import type { Api } from '../http.js';
import type { Draft } from '../edit.js';
import { requirePlugins } from '../create.js';
import { label, stableId } from '../factory.js';
import { omit } from '../policy.js';
import {
  child,
  component,
  guardModel,
  kids,
  modelName,
  one,
  pageReader,
  revision,
  tables,
  uid,
  verify,
} from '../tree.js';
import { checkKeys, type Context } from './forms.js';
import { documentTable, listPopup, stamp } from './workspace.js';

/** 只向指定操作列的 Space 追加按钮，不重建承载列表或替换原有表单。 */
export async function appendPopups(source: Api, draft: Draft, o: Opt, input: Obj) {
  checkKeys(input, 'view key collection actionColumn minimumWidth rowActions tables', '增量弹窗');
  ensure(input.view === 'popups', '增量弹窗需使用 popups 视图');
  const { collection, rowActions, actionColumn, minimumWidth, tables: specs } = input;
  guardModel(source.target, collection);
  ensure(Array.isArray(rowActions) && rowActions.length > 0 && rowActions.length <= 6, '需要一至六个行入口');
  ensure(specs && typeof specs === 'object' && !Array.isArray(specs), '需要关联列表配置');
  const block = one(
    tables(draft.root).filter((b) => uid(b) === o.block),
    '目标高性能表格',
  );
  ensure(
    modelName(block) === collection && (block['x-decorator-props']?.dataSource ?? 'main') === 'main',
    '目标表格的数据源或主表不一致',
  );
  const table = child(block, 'HighPerformanceTable');
  const cols = kids(table).filter(
    (n) => component(n) === 'TableV2.Column' && n['x-action-column'] === 'actions',
  );
  const column = one(
    cols.filter((c) => actionColumn === undefined || uid(c) === actionColumn),
    '操作列，多个时请指定 actionColumn',
  );
  const dest = child(column, 'Space');
  const key = stableId(uid(dest), ident(input.key, '弹窗 key'));
  const api = pageReader(source);
  const parent = await api.collection(collection);
  const ctx: Context = {
    api,
    plugins: await requirePlugins(api, ['high-performance-table', 'block-table']),
    missing: draft.missing,
  };
  draft.models.add(collection);
  const used = new Set<string>(),
    captions = new Set<string>();
  let added = false;
  for (const link of rowActions) {
    checkKeys(link, 'title table via', '行入口');
    const id = ident(link.table),
      caption = label(link.title);
    ensure(Object.hasOwn(specs, id), '未定义关联列表 ' + id);
    ensure(!used.has(id) && !captions.has(caption), '重复入口 ' + caption);
    used.add(id);
    captions.add(caption);
    ensure(typeof link.via === 'string' && link.via, '行入口必须明确反向关联');
    const spec = specs[id];
    checkKeys(
      spec,
      'title collection columns filters dataScope sort pageSize detailsLink form create edit exportTitle exportLines summary',
      '只读弹窗列表',
    );
    ensure(
      (spec.create ?? false) === false && (spec.edit ?? false) === false,
      '追加的关联列表仅支持只读查看',
    );
    const instance = stableId(key, id);
    const data = await documentTable(
      ctx,
      instance,
      { ...spec, create: false, edit: false },
      { via: link.via, parent },
    );
    if (!data) {
      omit(draft.missing, 'button', collection, caption, '关联列表没有可用列');
      continue;
    }
    const popup = listPopup(caption, data.block, collection, true);
    stamp(popup, instance, 'popup');
    const name = 'popup_' + uid(popup);
    const prior = dest.properties?.[name];
    if (prior) {
      ensure(revision(prior) === revision(popup), '同一入口配置已变化，已保留原状 ' + caption);
      continue;
    }
    ensure(
      !cols.some((c) => kids(c).some((space) => kids(space).some((btn) => btn.title === caption))),
      '已有同名行按钮，已保留原状 ' + caption,
    );
    const checks = await verify(api, popup);
    ensure(checks.valid, '关联列表配置错误 ' + checks.errors.slice(0, 8).join('，'));
    draft.models.add(spec.collection);
    draft.insert(dest, name, popup);
    added = true;
  }
  ensure(
    Object.keys(specs).every((id) => used.has(id)),
    '存在未引用的关联列表',
  );
  if (added && minimumWidth !== undefined) {
    const props = column['x-component-props'];
    ensure(Number.isInteger(minimumWidth) && minimumWidth >= 60 && minimumWidth <= 800, '操作列宽无效');
    ensure(Number.isInteger(props?.width), '原操作列宽度未明确，请省略 minimumWidth');
    if (props.width < minimumWidth)
      draft.patch(column, { 'x-component-props': { ...props, width: minimumWidth } });
  }
}
