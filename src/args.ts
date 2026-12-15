import { parseArgs } from 'node:util';
import { ensure, type Opt } from './config.js';

const envFlags = 'url api app role label mode root prefix';
export const commands: Record<string, string> = {
  'env add': '!env !url api app role label mode root prefix',
  'env update': '!env ' + envFlags,
  'env remove': '!env',
  'env use': '!env',
  'env show': 'env',
  'env list': '',
  'env login': '!env token-stdin allow-http',
  'env logout': '!env',
  'env check': 'env public',
  'collection inspect': 'env !name',
  'field inspect': 'env !collection !field',
  'page inspect': 'env !page',
  'page verify': 'env !page file',
  'page list': 'env !parent',
  'collection create': '!env !file',
  'field add': '!env !collection !file',
  'field update': '!env !collection !field !title',
  'page create': '!env !parent !title !key',
  'page build': '!env !parent !file',
  'block add': '!env !page !type collection block tab key',
  'block layout': '!env !page !block before after',
  'block remove': '!env !page !block',
  'table columns add': '!env !page !block !fields',
  'table configure': '!env !page !block !file',
  'table columns update': '!env !page !block !field width fixed before after',
  'form fields add': '!env !page !block !form !fields',
  'form layout': '!env !page !block !form !columns',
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
export const isWrite = (cmd: string) => !cmd.startsWith('env ') && !/( inspect| verify| list)$/.test(cmd);
const bool = new Set('dry-run json help public token-stdin allow-http'.split(' '));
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
  return [
    'Orchisky · NocoBase 1.7 定制版',
    '支持 --json。云端变更可用 --dry-run 预览，写入需明确 --env。可用 --expect <before> 检查起始指纹。',
    '登录凭据仅通过本机交互或管道输入。',
    '蓝图仅使用已有字段，缺项见 missing。默认使用表格内筛选，独立查询区需显式指定 form。',
    '新高性能表格自动启用筛选、方案筛选、列设置、字段排序、刷新。',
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
  if (cmd === 'block remove' && !o['dry-run'])
    ensure(o.expect, '删除区块请先 --dry-run，再传 --expect <before>');
  return { cmd, o, help: '' };
}
