import type { Api } from '../http.js';
import { type Obj, type Opt, ensure, stable } from '../config.js';
import { type Draft, pageBackup } from '../edit.js';
import { clean, component, entries, guardModel, modelName, revision, uid, walk } from '../tree.js';

// 1.7 InternalSubTable 会在旧配置传入 {value:false} 时生成一个空选择器。
// 必须与原生的五个节点逐项一致，含有任何人工添加的内容都不能按初始化处理。
function emptySelector(src: Obj) {
  const row = clean(src);
  for (const n of walk(row)) {
    if (!/^[a-z0-9]{11}$/.test(uid(n)) || !/^1\.7\.\d+$/.test(n['x-app-version'])) return false;
    delete n['x-uid'];
    delete n['x-app-version'];
    if (n._isJSONSchemaObject !== true || n.version !== '2.0') return false;
    delete n._isJSONSchemaObject;
    delete n.version;
  }
  return (
    stable(row) ===
    stable({
      type: 'void',
      'x-component': 'AssociationField.Selector',
      title: '{{ t("Select record") }}',
      'x-component-props': { className: 'nb-record-picker-selector' },
      properties: {
        grid: { type: 'void', 'x-component': 'Grid', 'x-initializer': 'popup:tableSelector:addBlock' },
        footer: {
          'x-component': 'Action.Container.Footer',
          'x-component-props': {},
          properties: {
            actions: {
              type: 'void',
              'x-component': 'ActionBar',
              'x-component-props': {},
              properties: {
                submit: {
                  title: '{{ t("Submit") }}',
                  'x-action': 'submit',
                  'x-component': 'Action',
                  'x-use-component-props': 'usePickActionProps',
                  'x-toolbar': 'ActionSchemaToolbar',
                  'x-settings': 'actionSettings:submit',
                  'x-component-props': { type: 'primary', htmlType: 'submit' },
                },
              },
            },
          },
        },
      },
    })
  );
}

// 不放宽恢复或版本指纹校验。仅对已知工作区行进行只读比对，步骤保存原始现状供完整回滚。
export function initializedCopy(root: Obj, original: Obj) {
  const copy = clean(root),
    all = new Map(walk(copy).map((n) => [uid(n), n]));
  const initializations: Obj[] = [];
  function compare(n: Obj, owner?: string) {
    const current = all.get(uid(n));
    if (!current) return;
    const name = modelName(n) || owner;
    if (
      component(n) === 'Action' &&
      n['x-action'] === 'customize:popup' &&
      !n['x-action-context'] &&
      name &&
      stable(current['x-action-context']) === stable({ collection: name, dataSource: 'main' })
    ) {
      delete current['x-action-context'];
      initializations.push({ id: uid(n), type: 'x-action-context' });
    }
    if (
      component(n) === 'CollectionField' &&
      n['x-component-props']?.mode === 'SubTableV2' &&
      stable(n['x-component-props']?.allowSelectExistingRecord) === stable({ value: false }) &&
      entries(n).length === 1 &&
      entries(current).length === 2
    ) {
      const [key, first] = entries(current)[0];
      if (
        /^[a-z0-9]{11}$/.test(key) &&
        component(first) === 'AssociationField.Selector' &&
        emptySelector(first)
      ) {
        delete current.properties[key];
        initializations.push({ id: uid(n), type: 'AssociationField.Selector' });
      }
    }
    for (const [, child] of entries(n)) compare(child, name);
  }
  compare(original);
  return { copy, initializations };
}

export function upgradeWorkspace(
  api: Api,
  d: Draft,
  o: Opt,
  grid: Obj,
  current: Obj[],
  rows: Obj[],
  collection: string,
) {
  const prior = pageBackup(api, uid(d.root), { backup: o.upgrade });
  ensure(
    prior.command === 'page fill' && Array.isArray(prior.steps) && prior.models[0] === collection,
    '需要原页面同一业务表的 page fill 备份',
  );
  const inserts = prior.steps.filter(
    (s: Obj) => s.kind === 'insert' && s.dest === uid(grid) && s.key === 'list_' + s.id,
  );
  ensure(
    current.length === 1 &&
      inserts.length === 1 &&
      rows.length === 1 &&
      uid(current[0]) === inserts[0].id &&
      component(inserts[0].data) === 'Grid.Row' &&
      !!inserts[0].data.properties?.col?.properties?.block,
    '仅可升级上次填充的单一业务工作区，不能替换其他内容',
  );
  ensure(uid(rows[0]) !== uid(current[0]), '升级需要新的蓝图 key，避免复用旧节点');
  ensure(!d.missing.length, '新配置仍有缺项，已保留原工作区');
  const { copy, initializations } = initializedCopy(d.root, inserts[0].data);
  ensure(
    revision(copy) === prior.after,
    '备份后有其他改动，不能替换工作区，请先使用 page verify --backup 核对',
  );
  for (const m of prior.models) {
    guardModel(api.target, m);
    d.models.add(m);
  }
  d.initializations.push(...initializations);
  // 先放置新行，后移除旧行。回滚按反向顺序恢复实际旧行，保留所有原有属性。
  d.insert(grid, 'list_' + uid(rows[0]), rows[0], current[0]);
  d.remove(current[0]);
}
