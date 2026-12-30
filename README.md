# nocobase-pro-cli

用命令行或 Agent 搭建 **NocoBase 1.7 定制版**的页面。给定一份 JSON 蓝图，`orchisky` 会读取目标实例的元数据，生成高性能表格、筛选、表单和操作按钮。也可以只改一列、一个筛选项或一个按钮。

[快速开始](#快速开始) · [逐项操作手册](docs/操作手册.md) · [Agent Skill](skills/orchisky-builder/SKILL.md) · [示例蓝图](examples/page.json) · [验收记录](docs/验收记录.md)

> 本项目独立维护，适配基线为 NocoBase 1.7.20 定制版。高性能表格依赖目标实例上的 `@orchisky/plugin-high-performance-table`，整页搭建还需 `@orchisky/plugin-block-table`。此仓库不包含服务端插件。原版 NocoBase 或不同版本的插件可能需要单独适配。

## 能做什么

| 任务 | 常用命令 |
| --- | --- |
| 管理多个实例，同一账号复用登录 | `env add` · `env login` · `env check` · [`env link`](docs/操作手册.md#复用同一账号的登录) |
| 查看表字段、页面和区块标识 | `collection inspect` · `page list` · `page inspect` |
| 建菜单分组、移动页面并保留链接 | `group create` · `page move` |
| 只读列表、编码详情和导出 | `page build` · [只读蓝图](examples/readonly.json) |
| 操作记录、固定数据范围和行内查看 | `page build` · [操作记录蓝图](examples/records/page.json) |
| 通过蓝图新建页面、填充已有空页或补齐列表 | `page build` · `page fill` · `table configure` |
| 放置、移动或移除指定区块 | `block add` · `block layout` · `block remove` |
| 微调列、筛选、抽屉和按钮 | `table columns add` · `table columns update` · `filter add` · `form fields add` · `action add` |
| 当前记录详情和一对多明细子表 | `details current` · `details subtables` |
| 配置导入查重及导出字段 | `import configure` · `export configure` |
| 回读检查和恢复可逆变更 | `page verify` · `page restore` |
| 在授权测试沙箱验收空表的弹窗 | [`sample ensure`](docs/操作手册.md#空列表的详情验收) |

**所有任务默认禁止建表、加字段和修改表字段。** 仅当用户明确要求相应数据库操作时，才可用专用命令传入精确的 `--confirm-schema` 目标。详见[表结构规则](docs/操作手册.md#02-数据表)。

按蓝图搭页面只使用已有字段。缺字段、含义未确认或按钮不可用时，先完成可配置部分，最后汇总缺项。新高性能表格默认开启筛选、方案筛选、列设置、字段排序、刷新。筛选放在表格内，已有页面的独立查询区保持原样。

新建或修改页面配置时，CLI 会在页底的隐藏 Markdown 区块中追加日期和一句修改说明。可用 `--note` 指定说明，打开「界面配置」查看记录。详见[页面修改记录](docs/操作手册.md#页面修改记录)。

## 快速开始

准备 Node.js 22.14 或更高版本及 npm。CLI 在本机通过 HTTP API 访问已部署的实例。普通构建和测试不需要平台源码或数据库。

```sh
git clone https://github.com/Mai-Mu/nocobase-pro-cli.git
cd nocobase-pro-cli
npm ci
npm run build
node dist/cli.js --help
```

在 Windows PowerShell 中也可以用 `npm.cmd` 和 `.\orchisky.cmd`。控制台如果只显示帮助，说明程序已经可以启动，无需先登录。

### 1. 只读检查环境

下面使用虚构地址。请换成你有权访问的实例根地址，不要带上 `/admin` 或登录凭据。

```sh
node dist/cli.js env add --env lab-test --url https://sandbox.example.com
node dist/cli.js env check --env lab-test --public
```

Windows 用户执行 `node dist/cli.js env login --env lab-test`，在终端中输入账号和密码，或在账号处按回车后粘贴已有令牌。其他平台和自动化任务通过凭据管理器向进程注入 `ORCHISKY_TOKEN_LAB_TEST`。变量名使用大写环境别名，短横线换成下划线。

```sh
node dist/cli.js env check --env lab-test
node dist/cli.js collection inspect --env lab-test --name t_ai_test_material
```

最后一条命令假设已存在[示例物料表](examples/material.json)。实际使用时请替换为目标表名。

### 2. 预览一次页面搭建

新环境默认为只读。若需在获准的测试沙箱搭建页面，用实际父菜单 ID 和表名前缀限定写入范围。下面假设父分组为 `101`，只允许操作以 `t_ai_test_` 开头的表。

```sh
node dist/cli.js env update --env lab-test --mode sandbox --root 101 --prefix t_ai_test_
```

同一实例和账号优先共用一个环境别名。仅调整菜单、表名前缀、读写模式或名称会保留登录。确认新范围后用[整页蓝图](examples/page.json)预览，或者用[缺项样例](examples/partial-page.json)查看字段、按钮缺失时的处理。

```sh
node dist/cli.js page build --env lab-test --parent 101 --file examples/page.json --dry-run --json
```

核对环境、页面和 `result.missing`。当 `result.status` 为 `preview` 且变更符合预期时，保留其他参数，将 `--dry-run` 换成 `--expect` 和本次返回的 `result.before` 值。完成后用返回的页面 UID 验收。

```sh
node dist/cli.js page verify --env lab-test --page PAGE_UID --file examples/page.json
```

`verified` 表示配置已写入并回读，`valid` 表示通过对应的配置检查。业务角色权限、浏览器渲染和实际导出文件仍需分别验证。

### 3. 已经有多个别名时复用登录

只用一个别名时无需迁移。Windows 旧版加密登录可直接使用。执行 `env login` 时会先核验现有登录，有效就直接返回。服务器令牌失效后才需要重新登录。

如果同一实例的同一账号已经拆成多个操作范围，例如 `lab-test`、`lab-pages`、`lab-lists`，可以保留别名和各自的写入限制，只维护 `lab-test` 的登录。

```sh
node dist/cli.js env link --env lab-test --aliases lab-pages,lab-lists --dry-run
```

核对账号和将被替换的本机登录后，去掉 `--dry-run` 完成一次关联。不同账号保持独立。详见[复用同一账号的登录](docs/操作手册.md#复用同一账号的登录)。

## 交给 Agent

在项目中打开 [AGENTS.md](AGENTS.md) 指向的 [orchisky-builder](skills/orchisky-builder/SKILL.md)，可以直接描述需求。

> 使用 orchisky-builder，在 lab-test 按 examples/page.json 预览物料列表。列出可用字段、缺失按钮和将要修改的页面。

> 只在指定列表的表内筛选里增加品牌，保留其他列和手工配置。完成后给出回读结果和恢复编号。

> 在已有空页里按蓝图搭建列表，保留原链接。点击编码查看当前记录，明细用子表格 V2。完成后检查页底修改记录。

[操作手册](docs/操作手册.md#按任务查找命令) 按功能列出 43 条命令及对应的自然语言示例。项目级 Skill 的入口是 [SKILL.md](skills/orchisky-builder/SKILL.md)，其中引用的操作手册和示例随项目一起提供。使用时请保留仓库目录结构。

在已获准的测试沙箱搭建带详情或二级弹窗的表格后，Agent 会按固定范围查空，仅缺数据时用 [sample ensure](docs/操作手册.md#空列表的详情验收) 补一条可识别的样例，打开弹窗核对。已有数据时不重复插入。

## 数据与恢复

- 默认配置目录为 `~/.nocobase-pro-cli`，可以通过 `ORCHISKY_HOME` 指定。Windows 登录使用当前用户的 DPAPI 保存令牌。不要提交环境配置、访问令牌、操作历史或私有页面快照。
- 写入必须显式指定 `--env`。先预览再提交，避免多人同时修改同一页。删除区块需提供明确的区块 UID 和起始指纹。
- [恢复操作](docs/操作手册.md#恢复一次配置变更)适用于同一环境、同一页面且之后未被改动的可逆增量。新建表、字段和页面不提供自动回滚。多请求操作中断时先回读实际状态。

## 开发与测试

```sh
npm test
npm pack
```

`npm test` 会先构建，再运行本地测试。可选的 [1.7.20 兼容性测试](docs/验收记录.md)需要另备对应平台源码和插件。`npm pack` 生成本地安装包，项目保留 `private: true`，不发布到 npm。

| 路径 | 内容 |
| --- | --- |
| [src/](src/) | CLI 入口、环境与 API 客户端、蓝图编译、区块配置和增量编辑 |
| [src/pages/](src/pages/) | 菜单、空页填充、只读页、[固定范围与排序](src/pages/query.ts)、详情、修改记录和页面核对 |
| [src/sample.ts](src/sample.ts) | 检查弹窗和固定范围，预览、写入并回读一条测试样例 |
| [examples/](examples/) | [整页](examples/page.json)、[只读](examples/readonly.json)、[缺项](examples/partial-page.json)、表与字段示例 |
| [examples/records/](examples/records/) | 配套的[操作记录蓝图](examples/records/page.json)和[虚构测试样例](examples/records/sample.json) |
| [skills/orchisky-builder/](skills/orchisky-builder/) | Agent 默认规则及界面描述，按任务查阅[菜单和页面](skills/orchisky-builder/references/pages.md)、[列表和详情](skills/orchisky-builder/references/tables.md)、[操作记录和弹窗验收](skills/orchisky-builder/references/records.md) |
| [test/](test/) | 按功能划分的测试、共享样例和可选的 [1.7.20 兼容性测试](test/compat/) |
| [docs/](docs/) | [操作手册](docs/操作手册.md)、[设计目标](docs/设计目标.md)、[阶段目标](docs/阶段目标.md)及[验收记录](docs/验收记录.md) |
