# MCP Bridge 0.3.0 使用记录

## 安装与升级

只在标准版“高级 → 扩展 → 扩展配置”管理本地扩展。先核对工程和页签没有待保存内容，保留旧配对包供恢复。升级协议时先通过隔离测试，重新启动本机主机。旧条目已加载时会拒绝重复 ID，在管理器中只移除原来的 EasyEDA Std MCP Bridge，再加载配对目录中的 manifest.json、main.js、icon.svg。确认 ID 自动显示为 mcpbridge，列表只有一个同名条目。刷新原标签后检查服务连接和版本，复核工程与活动子页。不要新增工具栏按钮，不把系统鼠标作为运行时依赖。

## 常用操作

| 工具 | 参数和结果 |
| --- | --- |
| lceda_workspace | 默认查询版本。action 为 tabs 时列出打开的工程、子页、活动和未保存标记。selection 读取选区。project 在私有目录保存当前工程多页源码，含在线 UUID |
| lceda_sheet_action | switch 传 expectDocument 和 target 两个页 UUID，切到已打开工程中的目标子页并回读。newSheet、rename、earlier、later、newSymbol、newFootprint 需要明确 apply。rename 另传 title |
| lceda_save | 传当前页 expectDocument 检查工程与各页的未保存标记。apply 为 true 且有改动时先备份整工程，再调用原生保存并轮询标记。editorClean 表示界面已清除星号。云端持久性还需重开验证 |
| lceda_view | 在指定文档上执行固定视图操作，包括缩放、选区、BOM、网表和检查窗口。请求成功仍需观察结果 |
| lceda_native_export | 指定 expectDocument 和 formats 数组，可组合 json、protel、pdf。PDF 采用本地引擎合并全部子页。先保存再导出，期间不切页。报告的是发起下载，检查下载目录中新增文件，核对标题、页数和引脚组 |
| lceda_library | action 支持 open、search、state、select、page、close。select 用结果 UUID 预览，page 用于商城分页。先查当前可用库。search 会向当前服务发送关键词 |
| lceda_part_assets | 传 id 为立创 C 编号，按需加 download 为 true。返回库符号、封装、脚号差异和 3D 引用。下载到 server/local/parts 的独立目录，含校验清单。缺件时检查 models、files 和 errors |
| lceda_library_document | 只对独立符号或封装文档生效。无参数保存源码快照，传完整 source 预览引脚或焊盘。写入需要已绑定 UUID、expectDocument、expectedHash、previewHash 和 apply。先备份再写入并回读。不自动保存 |

## 商城和库的区别

搜索示例为 `{"action":"search","source":"extended","kind":"symbol","keyword":"S9014"}`。kind 可用 symbol、footprint、spice、schematicModule、pcbModule、model3d。来源以编辑器实际名称为准。

- easyeda 对应系统库，user 对应用户贡献，mine 为工作区，following 为关注。lcsc 为商城关联库，SMT 为嘉立创贴片。basic 和 extended 按当前已加载结果的 JLCPCB Part Class 过滤基础库和扩展库。侧栏常用库是独立入口。
- shop 对应商城商品搜索。核对 C 编号、厂家、封装和 componentAvailable。商品卡显示“放置”表示有关联库件。没有关联信息时不能直接认定可放置。查询时排除自动切换的库和不匹配的旧结果。未命中仅代表本次加载范围。
- 先用 lceda_part_assets 核对数据表中的脚位定义、符号脚号及封装焊盘。库封装说明书不能替代元件数据表。3D 模型须有独立引用及可读取的文件。核对脚号集合并不能证明焊盘方位、尺寸或极性正确。
- 用 lceda_place_part 对同一编号预览坐标和引脚，核对后再按工具要求写入。不要为验证搜索而往用户工程放测试件。

## 验证范围

2026-12-16 在标准版 6.5.61 验证了配对包、五工程共 56 页清单、跨工程切页、整工程源码、原生 JSON、Protel、合并 PDF、库搜索和商品数据。JDQ-49A 的 12 页 PDF、477 个器件、248 组网络、1023 个物理引脚与整工程 JSON 核对通过。导出期间浏览器下载拦截会影响落盘，检查真实文件后才能报告成功。

S9014 货号 C20069130 的数据表共三页，首页标明 1 为 B、2 为 E、3 为 C。已下载符号、封装、STEP、OBJ，核对脚号并仅做放置预览。保存已验证干净工程跳过写入，带改动的保存流程只在模拟环境测试。新建、改名、排序、独立库件编辑和其他视图命令仍须在专用测试工程验证。绝不把空命令回包当作任意原生菜单均可执行。
