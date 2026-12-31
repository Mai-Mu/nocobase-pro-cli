# nocobase-pro-cli

用命令行或 Agent 搭建 **NocoBase 1.7 定制版**的页面。给定一份 JSON 蓝图，`orchisky` 会读取目标实例的元数据，生成高性能表格、筛选、表单和操作按钮。也可以只改一列、一个筛选项或一个按钮。

[快速开始](#快速开始) · [安装与验收](#安装与验收) · [逐项操作手册](docs/操作手册.md) · [Agent Skill](skills/orchisky-builder/SKILL.md) · [示例蓝图](examples/page.json)

## 快速开始

把下面整段发给**能操作你本机终端的 Agent**。它负责下载、安装和跨目录验收。同事无需预先拉代码，也不用提供登录信息。

```text
https://github.com/Mai-Mu/nocobase-pro-cli

请把这个仓库的 main 分支克隆到当前项目以外的新临时目录，按 README 的「安装与验收」为当前用户安装或更新 Orchisky。按你自己的类型选择安装项，全局 Skill 仅限手动调用。不要改业务项目、登录客户系统或索要 Token。装好后换到仓库外运行版本检查和 setup --check，告诉我版本、检查结果和以后怎么调用。
```

安装成功后打开一个新会话，在任意项目中手动输入。例如先让 Agent 做一次本地检查。

| 使用的工具 | 把这句话发给 Agent |
| --- | --- |
| Codex | `$orchisky-builder 只检查本机安装，列出支持的页面操作，不连接服务器。` |
| Claude Code | `/orchisky-builder 只检查本机安装，列出支持的页面操作，不连接服务器。` |
| 其他终端 Agent | `请用已安装的 Orchisky CLI 查看 --help，只说明页面操作。` 若找不到命令，附上安装时返回的 `entry` 路径 |

**首次使用客户环境时再登录。** 先告诉 Agent 目标环境和实例根地址，核对已有别名。需要登录时在本机终端操作。同一环境、同一账号已有有效登录时直接复用。旧版多个别名可按[登录复用说明](docs/操作手册.md#复用同一账号的登录)处理。

> 本项目独立维护，适配基线为 NocoBase 1.7.20 定制版。高性能表格依赖目标实例上的 `@orchisky/plugin-high-performance-table`，整页搭建还需 `@orchisky/plugin-block-table`。此仓库不包含服务端插件。原版 NocoBase 或不同版本的插件可能需要单独适配。

## 安装与验收

1. 检查 Git、Node.js 22.14 或更高版本以及 npm。用新的临时目录克隆本仓库的 `main`，进入下载目录。不要在业务项目内执行安装。
2. 根据下表**只运行一条**安装命令。Windows PowerShell 可将 `npm` 换成 `npm.cmd`。安装器在临时目录按锁文件安装构建依赖、编译并安装到当前用户目录，完成后清理构建目录。

| 当前 Agent | 在下载目录执行 |
| --- | --- |
| Codex | `npm run setup -- --agent codex` |
| Claude Code | `npm run setup -- --agent claude` |
| 明确需要两者 | `npm run setup -- --agent both` |
| 其他 Agent 或只用命令行 | `npm run setup -- --agent cli` |

3. 查看安装结果的 `entry` 和 `agent`。切换到仓库外，执行 `orchisky --version` 和 `orchisky setup --agent codex --check --json`，把 `codex` 换成第 2 步的选项。若 `onPath` 为 `false`，将两条命令开头的 `orchisky` 替换为 `node "返回的 entry 绝对路径"`。需确认版本与仓库一致、退出码为 0、`status` 为 `verified`。
4. 告知用户版本、验收结果及手动调用方式。仅安装 CLI 时也提供 `entry` 和 `manual`。可清理本次新建的临时下载目录。不要自动登录或修改已有客户配置。

安装器不改系统 PATH 或项目文件。全局 Skill 直接使用已安装的绝对路径，并自带手册和示例。可用同一段提示词更新，遇到手改文件会停止并显示位置。详见[安装目录与故障处理](docs/操作手册.md#00-当前用户安装)。

**更新源码、运行测试或推送 GitHub 都不会自动更新本机安装。** 升级 CLI 或配套 Skill 后，在新源码目录重新执行上表中对应的安装命令，再到仓库外验收。即使版本号没变，安装器也会比对文件内容并同步有变化的手册、示例和 Skill。

## 能做什么

| 任务 | 常用命令 |
| --- | --- |
| 管理多个实例，同一账号复用登录 | `env add` · `env login` · `env check` · [`env link`](docs/操作手册.md#复用同一账号的登录) |
| 查看表字段、页面和区块标识 | `collection inspect` · `page list` · `page inspect` |
| [按菜单盘点列表及 V2 明细](docs/操作手册.md#列出子页面) | `page list --group 采购管理 --with-tables` |
| [核对定义、建主表和明细并配对关联](docs/操作手册.md#按依赖建表和配对关联) | `collection inspect --definition` · `collection lookup` · `collection create` · `field add` |
| [盘点表、比对别名](docs/操作手册.md#盘点主数据源与比对表名)和[整理表分类](docs/操作手册.md#整理数据表分类) | `collection list` · `collection categorize` · `collection restore-categories` |
| 建菜单分组、移动页面并保留链接 | `group create` · `page move` |
| 只读列表、编码详情和导出 | `page build` · [只读蓝图](examples/readonly.json) |
| 操作记录、固定数据范围和行内查看 | `page build` · [操作记录蓝图](examples/records/page.json) |
| 通过蓝图新建页面、填充已有空页或补齐列表 | `page build` · `page fill` · `table configure` |
| [主从表单、按行打开关联台账、汇总和矩阵](docs/操作手册.md#多表业务页面) | [业务蓝图](examples/workspace.json) · `page fill` · `page verify --file` |
| 整页检查弹窗数据、按备份核对更新 | `sample inspect` · `page verify --backup` · [受保护的工作区升级](docs/操作手册.md#更新已填充的工作区) |
| 放置、移动或移除指定区块 | `block add` · `block layout` · `block remove` |
| 微调列、筛选、抽屉和按钮 | `table columns add` · `table columns update` · `filter add` · `form fields add` · `action add` |
| 当前记录详情和一对多明细子表 | `details current` · `details subtables` |
| 配置导入查重及导出字段 | `import configure` · `export configure` |
| 回读检查和恢复可逆变更 | `page verify` · `page restore` |
| 在授权测试沙箱验收空表的弹窗 | [`page verify --samples` 与 `sample ensure`](docs/操作手册.md#空列表的详情验收) · [自动编号和一行明细](examples/records/linked.json) |

**所有任务默认禁止建表、加字段和修改表字段。** 仅当用户明确要求相应数据库操作时，才可用专用命令传入精确的 `--confirm-schema` 目标。详见[表结构规则](docs/操作手册.md#02-数据表)。

按蓝图搭页面只使用已有字段。缺字段、含义未确认或按钮不可用时，先完成可配置部分，最后汇总缺项。新高性能表格默认开启筛选、方案筛选、列设置、字段排序、刷新。筛选放在表格内，已有页面的独立查询区保持原样。

新建或修改页面配置时，CLI 会在页底的隐藏 Markdown 区块中追加日期和一句修改说明。可用 `--note` 指定说明，打开「界面配置」查看记录。详见[页面修改记录](docs/操作手册.md#页面修改记录)。

## 从源码运行和连接测试环境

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
node dist/cli.js collection list --env lab-test --prefix t_ai_test_ --with-fields --json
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

在其他项目中先手动输入 `$orchisky-builder` 或 `/orchisky-builder`，再跟上需求。开发本仓库时，[AGENTS.md](AGENTS.md) 指向随仓库维护的 [orchisky-builder](skills/orchisky-builder/SKILL.md)。

> 在 lab-test 按随附的 examples/page.json 预览物料列表。列出可用字段、缺失按钮和将要修改的页面。

> 只在指定列表的表内筛选里增加品牌，保留其他列和手工配置。完成后给出回读结果和恢复编号。

> 在已有空页里按蓝图搭建列表，保留原链接。点击编码查看当前记录，明细用子表格 V2。完成后检查页底修改记录。

[操作手册](docs/操作手册.md#按任务查找命令) 按功能列出命令及对应的自然语言示例。若手动复制源码，请保留仓库目录结构。全局安装不依赖下载目录。

在已获准的测试沙箱搭建带详情或二级弹窗的表格后，用 `page verify --env lab-test --root 101 --page PAGE_UID --samples` 同时核对配置和各表固定范围。Agent 默认用 [sample ensure](docs/操作手册.md#空列表的详情验收) 为本次搭建的空表补一条可识别的样例，打开弹窗核对。已有数据就复用。自动编号的单据可通过现有测试资料或一行明细定位，缺少合格资料时逐表说明。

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
| [scripts/setup.mjs](scripts/setup.mjs) · [src/setup.ts](src/setup.ts) | 一键构建、当前用户安装、手动调用规则和跨目录自检 |
| [src/](src/) | CLI 入口、环境与 API 客户端、蓝图编译、区块配置和增量编辑 |
| [src/pages/](src/pages/) | 菜单、空页填充、只读页、[固定范围与排序](src/pages/query.ts)、详情、修改记录和页面核对 |
| [src/sample.ts](src/sample.ts) | 检查弹窗和固定范围，预览、写入并回读一条测试样例 |
| [examples/](examples/) | [整页](examples/page.json)、[只读](examples/readonly.json)、[缺项](examples/partial-page.json)、表与字段示例 |
| [examples/records/](examples/records/) | 配套的[操作记录蓝图](examples/records/page.json)和[虚构测试样例](examples/records/sample.json) |
| [skills/orchisky-builder/](skills/orchisky-builder/) | Agent 默认规则及界面描述，按任务查阅[菜单和页面](skills/orchisky-builder/references/pages.md)、[列表和详情](skills/orchisky-builder/references/tables.md)、[操作记录和弹窗验收](skills/orchisky-builder/references/records.md) |
| [test/](test/) | 按功能划分的测试、共享样例和可选的 [1.7.20 兼容性测试](test/compat/) |
| [docs/](docs/) | [操作手册](docs/操作手册.md)、[设计目标](docs/设计目标.md)、[阶段目标](docs/阶段目标.md)及[验收记录](docs/验收记录.md) |
