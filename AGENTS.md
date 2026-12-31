# 独立 CLI 项目

若当前任务是安装或更新，请按 [README 安装与验收](README.md#安装与验收)选择当前 Agent，在仓库外验证。全局 Skill 仅允许用户手动调用。不要向业务项目写入本仓库的规则、依赖或配置。安装无需客户环境、登录或令牌。

涉及公司 1.7 页面搭建、查询、微调或验证时，先读 [orchisky-builder](skills/orchisky-builder/SKILL.md) 和 [逐项操作手册](docs/操作手册.md)。本目录可用 `.\orchisky.cmd` 执行。代码变更后用 `npm.cmd test` 构建和验证，按影响范围更新命令手册、Skill 和测试。

所有任务遵守 [Skill 表结构规则](skills/orchisky-builder/SKILL.md#所有任务的表结构规则)。除非用户明确要求，严禁建表、加字段或改表字段。对缺失或含义未确认的字段、不可用按钮直接跳过，完成可用部分后统一列出缺项。默认用高性能表格内置筛选，不新增上方查询区。新放表格的五项开关和验收方式见 [Skill 默认规则](skills/orchisky-builder/SKILL.md#按蓝图画页面的默认规则)。

同一客户、环境、账号优先复用原有登录，按 [Skill 确认目标](skills/orchisky-builder/SKILL.md#确认目标)核对。不要按任务或页面拆分登录。

开发不依赖主项目。只有明确进行本机 1.7 兼容性验收时才用 `test/compat`，该测试固定为内存 SQLite。正常测试不得访问其他云端环境。不要把登录信息、物料记录、私有页面快照或用户目录的配置放进本项目。

## CLI 与配套 Skill 升级交付

维护本仓库的 CLI 或 `orchisky-builder` 时，除非用户另有要求，每次升级都完成以下步骤。仅安装、查询或使用工具时不执行 Git 提交和推送。

1. 同步检查命令、Skill 及其参考文档、手册、示例和测试，按改动范围更新。在本仓库运行 `npm.cmd test`。
2. 按 [README 安装与验收](README.md#安装与验收) 同步当前用户的 CLI 和配套 Skill。Codex 使用 `npm.cmd run setup -- --agent codex`。在仓库外核对版本和 `setup --agent codex --check --json`，确认结果为 `verified` 且包含预期 Skill。
3. 在本仓库核对 GitHub 远端与跟踪分支，审查暂存内容，只提交本次升级涉及的源码、Skill、文档、示例和测试等文件。不要提交客户数据、登录配置、本机安装副本或无关改动。提交并推送至对应的 GitHub 分支，回读远端提交号并报告版本、验证结果和提交链接。若推送受阻，保留本地提交并说明原因，禁止强推。
