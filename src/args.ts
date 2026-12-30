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
  'env check': 'env public',
  'collection inspect': 'env !name',
  'field inspect': 'env !collection !field',
  'page inspect': 'env !page',
  'page verify': 'env !page file',
  'sample ensure': '!env !page !block file',
  'page list': 'env !parent',
  'group create': '!env !parent !key !title before',
  'page move': '!env !page !from !parent title',
  'collection create': '!env !file confirm-schema',
  'field add': '!env !collection !file confirm-schema',
  'field update': '!env !collection !field !title confirm-schema',
  'page create': '!env !parent !title !key',
  'page build': '!env !parent !file',
  'page fill': '!env !page !file tab',
  'block add': '!env !page !type collection block tab key',
  'block layout': '!env !page !block before after',
  'block remove': '!env !page !block',
  'table columns add': '!env !page !block !fields',
  'table configure': '!env !page !block !file',
  'details subtables': '!env !page !block !file',
  'details current': '!env !page !block',
  'table columns update': '!env !page !block !field width fixed before after show-time',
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
  'page restore': '!env !page !backup',
};
export const isWrite = (cmd: string) =>
  cmd !== 'setup' && !cmd.startsWith('env ') && !/( inspect| verify| list)$/.test(cmd);
const bool = new Set(
  'check dry-run json help public token-stdin allow-http force standard show-time'.split(' '),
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
  return [
    'Orchisky · NocoBase 1.7 定制版',
    'setup --help 查看当前用户安装方式。全局 Skill 仅手动调用。--version 查看版本。',
    '支持 --json。云端变更可用 --dry-run 预览，写入需明确 --env。可用 --expect <before> 检查起始指纹。',
    '同一环境优先沿用同一别名。仅调整 --root、--prefix、--mode 会保留登录，操作范围仍独立校验。',
    'env login 先验证已有登录。主动换账号可用 --force。凭据仅通过本机交互、管道或对应环境变量输入。',
    'env link --env dev --aliases pages,lists --dry-run 核对同一实例、角色和账号，去掉 --dry-run 关联登录。',
    '仅当用户明确要求建表或改字段才可提交。建表传 --confirm-schema 表名，增改字段传 --confirm-schema 表名.字段名。预览不写入。',
    '蓝图仅使用已有字段，缺项见 missing。默认使用表格内筛选，独立查询区需显式指定 form。',
    '新高性能表格自动启用筛选、方案筛选、列设置、字段排序、刷新。',
    'page fill 按蓝图填充已有空页签，保留原链接。建页与修改页面配置自动在页底维护隐藏 Markdown，可传 --note <简短说明>。恢复备份不追加。',
    '新表单和详情默认水平布局、标题右对齐、120 px、超长换行、显示冒号。已有表单用 form layout --standard 单独套用，--columns 仅调整每行列数。',
    '详情中的一对多子表默认使用子表格 V2，隐藏字段标题，上方分组为「明细」。已有子表用 details subtables 指定字段 UID 和路径，保留现有列并按需补列。',
    'details current 的 --block 指定只读详情区块 UID，补齐「详情 → 当前记录」的操作配置区，保留字段与业务按钮。',
    'page build 支持只读资料蓝图 view=readonly。用 detailsLink 指定详情入口，exportTitle 指定导出名称。',
    '搭完表格后用 sample ensure --dry-run 检查详情入口和固定范围。空表用 --file 预览一行测试数据，带 --expect 提交。只用于获准的测试沙箱。',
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
  if (['group create', 'page move'].includes(cmd) && !o['dry-run'])
    ensure(o.expect, '菜单变更请先 --dry-run，再传 --expect <before>');
  return { cmd, o, help: '' };
}
