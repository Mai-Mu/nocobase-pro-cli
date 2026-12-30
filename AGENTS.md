# 独立 CLI 项目

若当前任务是安装或更新，请按 [README 安装与验收](README.md#安装与验收)选择当前 Agent，在仓库外验证。全局 Skill 仅允许用户手动调用。不要向业务项目写入本仓库的规则、依赖或配置。安装无需客户环境、登录或令牌。

涉及公司 1.7 页面搭建、查询、微调或验证时，先读 [orchisky-builder](skills/orchisky-builder/SKILL.md) 和 [逐项操作手册](docs/操作手册.md)。本目录可用 `.\orchisky.cmd` 执行。代码变更后用 `npm.cmd test` 构建和验证，按影响范围更新命令手册、Skill 和测试。

所有任务遵守 [Skill 表结构规则](skills/orchisky-builder/SKILL.md#所有任务的表结构规则)。除非用户明确要求，严禁建表、加字段或改表字段。对缺失或含义未确认的字段、不可用按钮直接跳过，完成可用部分后统一列出缺项。默认用高性能表格内置筛选，不新增上方查询区。新放表格的五项开关和验收方式见 [Skill 默认规则](skills/orchisky-builder/SKILL.md#按蓝图画页面的默认规则)。

同一客户、环境、账号优先复用原有登录，按 [Skill 确认目标](skills/orchisky-builder/SKILL.md#确认目标)核对。不要按任务或页面拆分登录。

开发不依赖主项目。只有明确进行本机 1.7 兼容性验收时才用 `test/compat`，该测试固定为内存 SQLite。正常测试不得访问其他云端环境。不要把登录信息、物料记录、私有页面快照或用户目录的配置放进本项目。
