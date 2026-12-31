# 列表、关联与详情

## 已有列表

- 已有列表要补齐关联列、表内筛选和导出设置时按手册编写列表蓝图，调用 `table configure`。列清单保留全部已有列，核对本实例的真实关联路径，预览不可逆时保留原始快照。补齐五项开关用 `defaults: true`，按蓝图设置 `pageSize`。明确需要导出且缺少该按钮时同时传 `ensureExport: true` 和 `exportTitle`。保留原多对一列时，按实际显示字段填写 `labelField`，回读核对筛选和导出使用关联名称。
- 增删或排序表内筛选用 `filter add`、`filter remove`、`filter configure`，无需传位置。操作符由用户查询时选择。缺少对应按钮时跳过，不能改用独立查询区替代。
- 只拉字段时选择 `table columns add` 或 `form fields add`。新增抽屉用 `--form create`，行编辑用 `--form edit`。表字段的创建或改名需用户明确要求。
- 新建按钮用 `action add`，改标题、尺寸用 `action configure`。实际导入导出配置分别用 `import configure` 和 `export configure`。核对查重、必填列和展示顺序。配置按钮不自动执行数据操作。
- 二开 1.7 的 `ExportAttachmentAction` 直接显示标题。使用纯文本「导出」或用户指定的纯文本，禁止写入翻译表达式。回读时核对 `actions[].title`。旧按钮显示表达式时用 `action configure --action export --title 导出` 单独修正，不修改导出字段或文件名。

## 关联与筛选深度

- 已有表格需要追加按当前行过滤的只读关联弹窗时，用 [table popups](../../../docs/操作手册.md#已有表格追加只读行弹窗)。按[示例](../../../examples/popups.json)配置 `rowActions` 和 `via`，附加条件用 `dataScope`。如果有多个操作列，从 `page inspect --structure` 确认 `actionColumn` 的 UID。核对原有按钮、列宽和每个来源的可见范围。

- 主从页面保留原有联动和多对一列的显示配置。用主表的一层 `hasMany` 路径（如 `lines.name`）配置表内筛选，先确认目标表及字段。用 `page verify` 分别校验主表和子表的同名字段。有可读样本时核对筛选结果和主从关联，无需改动业务记录。没有已核实的统计字段时，把明细计数列列为缺项。
- 一对多展示列用 `{"path":"lines","labelField":"item.name","title":"物料名称"}`，详情用只读子表，表内筛选用完整路径 `lines.item.name`。列表最多跨四层关联，可通过单值关联找到上游的明细集合，如 `source.lines`，整条路径只经过一次一对多。当前行下钻用 `relatedView` 指定关联名、标题及明细列，核对数据只属于所选行。导出保留主表一条记录一行，说明略过的多值列和无法计算的汇总项。
- 1.7 内置筛选最多跨两层关联，接口可查仍需核对下拉选项。名称路径过深时可用经验证的浅层编码外键，标题明确标注「编码」。记录为空时只报告配置、查询可执行和空状态，不能据此认定有值匹配、文件导出或业务操作通过。

## 编号链接和当前记录

- 用 `table configure` 的 `detailsLink` 和 `detailsTitle` 配编号详情。给已有普通编号列补只读详情时显式加 `linkExisting:true`。保留已有跳转参数、业务按钮、链接开关和弹窗，回读核对详情字段及布局。确认业务组件读取真实数据，只有演示内容的按钮跳过并说明。
- 通过主表编号或行操作查看本行时，使用原生「详情 → 当前记录」结构。主表的 `DetailsBlockProvider` 通过 `useDetailsDecoratorProps` 读取当前记录。内部 `Details` 先放字段网格，后放 `details:configureActions` 单列操作区。操作区默认留空。修补指定旧抽屉可用 `details current`，目标是详情区块 UID。保留已有字段和业务按钮，不把关联记录或其他记录改绑成当前记录。

## 一对多明细

- **详情中的一对多字段统一使用子表格 V2，关闭「显示标题」，表格上方放「明细」分组标题。** 编号详情和行操作的只读抽屉都适用。字段模式为 `SubTableV2`，子组件为 `AssociationField.SubTableV2`，字段的 `x-decorator-props.showTitle` 为 `false`。分组使用原生 `Divider`，连续的子表共用一处分组，保留各列表头。
- 用户要求调整旧详情时，先从 `page inspect` 的 `detailSubtables` 核对区块与字段 UID，再用 `details subtables` 预览、按指纹提交并回读。保留人工配置，空子表按蓝图补列，已有分组不可重复。不要把详情规则套用到新增、编辑表单或其他页面。
