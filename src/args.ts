import { parseArgs } from 'node:util';
import { ensure, type Opt } from './config.js';

const envFlags = 'url api app role label mode root prefix';
export const commands: Record<string, string> = {
  setup: 'agent check dry-run',
  'env add': '!env !url api app role label mode root prefix',
  'env update': '!env ' + envFlags,
  'env remove': '!env',
  'env use': '!env',
  'env show': 'env',
  'env list': '',
  'env login': '!env token-stdin allow-http force',
  'env link': '!env !aliases dry-run',
  'env logout': '!env',
  'env check': 'env public plugins',
  'collection list': 'env prefix with-fields compare',
  'collection lookup': '!env !name !field !values',
  'collection categorize': '!env !file',
  'collection restore-categories': '!env !backup',
  'collection inspect': 'env !name definition',
  'field inspect': 'env !collection !field definition',
  'page inspect': 'env !page structure explain',
  'page verify': 'env !page file tab backup root samples',
  'sample inspect': '!env !page root',
  'sample ensure': '!env !page !block file root',
  'page list': 'env parent group with-tables',
  'group create': '!env !parent !key !title before',
  'page move': '!env !page !from !parent title',
  'collection create': '!env !file confirm-schema',
  'field add': '!env !collection !file confirm-schema',
  'field update': '!env !collection !field !title confirm-schema',
  'page create': '!env !parent !title !key',
  'page build': '!env !parent !file',
  'page fill': '!env !page !file tab root upgrade',
  'block add': '!env !page !type collection block tab key',
  'block layout': '!env !page !block before after',
  'block remove': '!env !page !block',
  'table columns add': '!env !page !block !fields',
  'table configure': '!env !page !block !file',
  'table popups': '!env !page !block !file root',
  'details subtables': '!env !page !block !file',
  'details current': '!env !page !block',
  'table columns update': '!env !page !block !field width fixed before after show-time no-grouping root',
  'form fields add': '!env !page !block !form !fields',
  'form layout': '!env !page !block !form columns standard',
  'form validation': '!env !page !block !form !field !required',
  'filter add': '!env !page !block !field operator placement',
  'filter configure': '!env !page !block !field operator before after placement',
  'filter remove': '!env !page !block !field placement',
  'action add': '!env !page !block !action fields',
  'action configure': '!env !page !block !action title size',
  'import configure': '!env !page !block !fields unique duplicate',
  'export configure': '!env !page !block !fields title',
  'page restore': '!env !page !backup root',
};
export const isWrite = (cmd: string) =>
  cmd !== 'setup' && !cmd.startsWith('env ') && !/( inspect| verify| list| lookup)$/.test(cmd);
const bool = new Set(
  'check dry-run json help public token-stdin allow-http force standard show-time no-grouping with-fields with-tables definition plugins structure explain samples'.split(
    ' ',
  ),
);
export function usage(only = '') {
  const lines = Object.entries(commands)
    .filter(([cmd]) => cmd.startsWith(only))
    .map(
      ([cmd, flags]) =>
        '  orchisky ' +
        cmd +
        ' ' +
        flags
          .split(' ')
          .filter(Boolean)
          .map((f) => {
            const name = f.replace(/^!/, '');
            const v = '--' + name + (bool.has(name) ? '' : ' <值>');
            return f.startsWith('!') ? v : '[' + v + ']';
          })
          .join(' '),
    );
  if (only === 'setup')
    return [
      ...lines,
      '仅安装到当前用户。--agent 可选 codex、claude、both 或 cli（只装命令）。Claude Code 会话默认 claude，其余默认 codex。',
      '手动调用 Codex 的 $orchisky-builder 或 Claude Code 的 /orchisky-builder。安装后重新打开会话。',
      '--dry-run 预览安装路径，--check 只核对已安装的版本和文件。两者不可同时使用。支持 --json。',
      '无需登录。不会修改业务项目、环境配置或系统 PATH。若 onPath 为 false，请使用返回的绝对路径。',
    ].join('\n');
  if (
    only === 'field' ||
    only.startsWith('field ') ||
    only === 'collection create' ||
    only === 'collection inspect' ||
    only === 'collection lookup'
  )
    return [
      ...lines,
      'inspect --definition 查看字段定义、自动编号、关联和显示字段。collection lookup --field 标识字段 --values 值1,值2 仅查前缀内指定值对应的 ID，不能用来遍历业务数据。',
      '先用 --dry-run 核对定义与关联。仅明确授权时去掉 --dry-run，传 --expect <before> 和 --confirm-schema <表名或表名.字段名>。',
      '子表用 m2o 指向已建主表，再在主表 field add 添加 o2m，用 reverseOf 指定子表已有的 m2o 字段名。不能直接传 reverseKey。',
    ].join('\n');
  if (only === 'collection' || only.startsWith('collection '))
    return [
      ...lines,
      '支持 --json。list 默认取环境表名前缀内的主数据源元数据。--with-fields 批量读字段，--compare 按文件里的 expected 表名及明确别名比对。',
      'categorize 读取 groups 清单，按 name 和 collections 调整数据表分类。改名须声明 from.id 和 from.name，不动菜单。',
      '分类提交与 restore-categories 均先用 --dry-run，核对后传 --expect <before>。恢复保留新增空分类。',
      '仅在用户明确要求建表时才用 collection create 和 --confirm-schema。表分类、盘点、比对都不需要建表。',
    ].join('\n');
  return [
    'Orchisky · NocoBase 1.7 定制版',
    'setup --help 查看当前用户安装方式。全局 Skill 仅手动调用。--version 查看版本。',
    '支持 --json。云端变更可用 --dry-run 预览，写入需明确 --env。可用 --expect <before> 检查起始指纹。',
    '同一环境优先沿用同一别名。仅调整 --root、--prefix、--mode 会保留登录，操作范围仍独立校验。',
    'env login 先验证已有登录。主动换账号可用 --force。凭据仅通过本机交互、管道或对应环境变量输入。',
    'env check --plugins 列出已启用插件名。page inspect --structure 只读查看组件、绑定和弹窗层级，不返回原始页面或记录。',
    'page list 指定 --parent 菜单 ID 或 --group 分组全名。加 --with-tables 只读盘点直接子页的表格与 V2 明细，不查业务记录。',
    'page inspect --explain 只读识别表单中的 HTML 表格、合并单元格、绑定字段和页底 Codex 修改说明。',
    'env link --env dev --aliases pages,lists --dry-run 核对同一实例、角色和账号，去掉 --dry-run 关联登录。',
    '仅当用户明确要求建表或改字段才可提交。建表传 --confirm-schema 表名，增改字段传 --confirm-schema 表名.字段名。预览不写入。',
    'collection list 按环境表名前缀盘点主数据源及分类。--prefix 进一步缩小范围，--with-fields 同时读取字段与关联摘要。',
    'collection categorize --file 按清单整理数据表分类，区别于菜单分组。collection restore-categories --backup 恢复原关联与名称，保留新建的空分类。先 --dry-run，再 --expect <before>。',
    '蓝图仅使用已有字段，缺项见 missing。默认使用表格内筛选，独立查询区需显式指定 form。',
    '新高性能表格自动启用筛选、方案筛选、列设置、字段排序、刷新。',
    '本表整数列用 table columns update --no-grouping 配置列表与只读详情不分组。workspace 列可声明 noGrouping: true。旧版高性能表格可能忽略列表设置，需在浏览器核对。',
    'page fill 按蓝图填充已有空页签，保留原链接。建页与修改页面配置自动在页底维护隐藏 Markdown，可传 --note <简短说明>。恢复备份不追加。',
    '新表单和详情默认水平布局、标题右对齐、120 px、超长换行、显示冒号。已有表单用 form layout --standard 单独套用，--columns 仅调整每行列数。',
    '详情中的一对多子表默认使用子表格 V2，隐藏字段标题，上方分组为「明细」。已有子表用 details subtables 指定字段 UID 和路径，保留现有列并按需补列。',
    'details current 的 --block 指定只读详情区块 UID，补齐「详情 → 当前记录」的操作配置区，保留字段与业务按钮。',
    'page build 支持只读资料蓝图 view=readonly。用 detailsLink 指定详情入口，exportTitle 指定导出名称。',
    '多级关联列表用 view=workspace。page verify --file 核对蓝图，--backup 单独核对整页。父菜单未持久设置时可在支持的命令传 --root 限定本次操作。',
    'table popups 用 --block 指定已有高性能表格，按 --file 的 actionColumn 与 rowActions 追加只读关联弹窗。通过 via 限定当前行。先 --dry-run，再传 --expect <before>。',
    'page verify --env <沙箱> --samples 同时检查整页弹窗数据。valid 只表示页面配置，samples.needsSample 表示待补样例的区块数。',
    '只升级上次填充且未被改动的工作区。page fill --upgrade <原备份> 需不同蓝图 key，先 --dry-run 后传 --expect <before>。',
    '测试沙箱先用 sample inspect --page <UID> 核对各表弹窗。有弹窗的空表用 sample ensure --block <UID> --file <样例> --dry-run 预览一行，带 --expect 提交并打开详情。动态范围从来源行核对。',
    '自动编号的单头可以用 references 指定现有 TEST- 资料，group 统一组织，detail 同建一行明细。marker 可取关联或明细字段。参见操作手册「空列表的详情验收」。',
    'group create 在限定的父分组下建子分组。page move 在同一范围内的两个子分组间移动页面，保留链接。两项均先预览再提交。',
    ...(!only || 'block remove'.startsWith(only)
      ? [
          'block remove 用 --block 指定区块 UID，多个用英文逗号分隔。先 --dry-run，执行时传 --expect <before>。',
        ]
      : []),
    ...lines,
  ].join('\n');
}
export function parse(argv: string[]) {
  const start = argv.findIndex((f) => f.startsWith('-'));
  const cmd = argv.slice(0, start < 0 ? argv.length : start).join(' ');
  if (!cmd || argv.includes('--help') || argv.includes('-h')) {
    ensure(!cmd || Object.keys(commands).some((c) => c.startsWith(cmd)), '未知命令');
    return { help: usage(cmd), cmd, o: {} as Opt };
  }
  ensure(Object.hasOwn(commands, cmd), '未知命令，请运行 orchisky --help');
  const spec = commands[cmd].split(' ').filter(Boolean);
  const flags = spec.map((k) => k.replace(/^!/, ''));
  flags.push('json');
  if (isWrite(cmd)) flags.push('dry-run', 'expect');
  if (
    isWrite(cmd) &&
    (cmd === 'page build' ||
      cmd === 'page create' ||
      (flags.includes('page') && !['page move', 'page restore', 'sample ensure'].includes(cmd)))
  )
    flags.push('note');
  let tokens;
  try {
    tokens = parseArgs({
      args: start < 0 ? [] : argv.slice(start),
      tokens: true,
      options: Object.fromEntries(flags.map((k) => [k, { type: bool.has(k) ? 'boolean' : 'string' }])),
    }).tokens;
  } catch {
    throw Error('参数错误或不支持的选项。用法\n' + usage(cmd));
  }
  const o: Opt = Object.create(null);
  for (const token of tokens) {
    if (token.kind !== 'option') throw Error('参数格式错误');
    ensure(!Object.hasOwn(o, token.name), '请勿重复指定 --' + token.name);
    o[token.name] = String(token.value ?? 'true');
    ensure(o[token.name].trim(), '参数不能为空');
  }
  for (const k of spec) if (k.startsWith('!')) ensure(o[k.slice(1)], '需要 --' + k.slice(1));
  if (cmd === 'setup') ensure(!(o.check && o['dry-run']), '--check 和 --dry-run 不能同时使用');
  if (cmd === 'env check') ensure(!(o.public && o.plugins), '--plugins 需要登录');
  if (cmd === 'page list') ensure(!!o.parent !== !!o.group, '请指定 --parent 或 --group，二选一');
  if (cmd === 'page verify' && o.tab) ensure(o.file, '--tab 需要搭配 --file 核对业务页签');
  if (cmd === 'page verify' && o.samples) ensure(o.env, '--samples 需要明确指定 --env 测试沙箱');
  if (cmd === 'page verify' && o.backup) ensure(!o.file, '--backup 与 --file 请分开核对');
  if (cmd === 'page fill' && o.upgrade && !o['dry-run'])
    ensure(o.expect, '升级原工作区请先 --dry-run，再传 --expect <before>');
  if (cmd === 'form layout') ensure(o.columns || o.standard, '需要 --columns 或 --standard');
  if (cmd === 'sample ensure' && !o['dry-run'])
    ensure(o.file && o.expect, '请先用 --file 和 --dry-run 预览测试数据，再传 --expect <before>');
  if (flags.includes('confirm-schema') && !o['dry-run'])
    ensure(
      o['confirm-schema'],
      '默认禁止建表或增改字段。仅当用户明确要求时才可指定 --confirm-schema 及对应目标',
    );
  if (cmd === 'block remove' && !o['dry-run'])
    ensure(o.expect, '删除区块请先 --dry-run，再传 --expect <before>');
  if (cmd === 'details subtables' && !o['dry-run'])
    ensure(o.expect, '调整详情子表请先 --dry-run，再传 --expect <before>');
  if (cmd === 'details current' && !o['dry-run'])
    ensure(o.expect, '补齐当前记录详情请先 --dry-run，再传 --expect <before>');
  if (cmd === 'table popups' && !o['dry-run'])
    ensure(o.expect, '追加只读关联弹窗请先 --dry-run，再传 --expect <before>');
  if (['group create', 'page move'].includes(cmd) && !o['dry-run'])
    ensure(o.expect, '菜单变更请先 --dry-run，再传 --expect <before>');
  if (['collection categorize', 'collection restore-categories'].includes(cmd) && !o['dry-run'])
    ensure(o.expect, '表分类变更请先 --dry-run，再传 --expect <before>');
  return { cmd, o, help: '' };
}
