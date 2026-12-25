# EasyEDA Standard MCP

连接嘉立创 EDA 标准版和 MCP 客户端。0.5.0 增加标准库资源缓存、离线 3D 浏览、模型绑定、铺铜区和丝印调整，详见 [PCB 指南](docs/PCB.md)。业务工具支持热更新，已配对的 Bridge 0.4.0 无需重新导入。主要在 Windows、Node.js 24 和网页版标准版 6.5.61 上验证。专业版未验收。

[开发过程与问题复盘](docs/DEVELOPMENT.md) · [配套 AI 技能](https://github.com/denjhang/easyeda-standard-skill) · [版本与下载](https://github.com/denjhang/easyeda-standard-mcp/releases)

## 启动

下载 Release 的 ZIP 并解压。需要 Node.js 22 或更新版本、npm 和首次安装依赖时的网络。用 PowerShell 在仓库根目录运行以下命令。Windows 也可直接执行 `.\start.ps1`。

```powershell
npm.cmd run setup
npm.cmd start
```

保留服务终端。程序仅监听本机，扩展连接 3579 端口，MCP 使用 3580 端口。若已有实例，请复用它。不要同时启动 HTTP 和 stdio 服务。

1. 在[标准版编辑器](https://lceda.cn/editor)打开“高级”，鼠标缓慢移到“扩展”。行变蓝后向右移动进入“扩展配置”，选择“加载扩展”。
2. 从终端输出的 `core/local/MCP-Bridge-0.4.0/` 目录同时选中 `manifest.json`、`main.js` 和 `icon.svg`。核对自动出现的 ID 为 `mcpbridge`。升级时替换同 ID 的旧扩展。配对文件仅供本机使用，请勿上传。
3. 保存未提交的图纸，按编辑器提示启用并刷新。连接后可在空白编辑器调用 `lceda_bridge_capabilities`，核对 `adapter` 为 `0.4.0`，`pcbProtocol` 为 `true`。此检查只确认协议。打开 PCB 后再用 `lceda_pcb_inspect` 核对目标和写入条件。
4. 将 MCP 客户端的 Streamable HTTP 地址设为 `http://127.0.0.1:3580/mcp`。Codex 可用下列命令注册。

```powershell
node core/control.mjs lceda_hot_status
node core/control.mjs easyeda_get_context
node core/control.mjs list
codex mcp add lceda_std --url http://127.0.0.1:3580/mcp
```

只提供 stdio 的客户端可在 setup 后使用 `node server/hot/host.mjs --stdio`。客户端若缓存工具列表，可重新连接客户端。不要重新导入扩展。

## MCP 工具

按实物脚序制作面包板接线图时，先读 [TTL 原理图的原件复用、网络端口和逐脚验收](docs/TTL-SCHEMATICS.md)。

| 用途 | 工具 |
| --- | --- |
| 服务、连接和页面 | lceda_hot_status、get_connection_status、easyeda_doctor、easyeda_get_context、get_document_info、lceda_inspect_sheet、lceda_open_schematic |
| 库件和实例 | lceda_search_parts、lceda_read_part、lceda_place_part、easyeda_list_components、easyeda_get_component、easyeda_get_bom、find_objects |
| 网络和编辑 | easyeda_list_nets、easyeda_trace_net、easyeda_connect_pins、easyeda_add_component、easyeda_edit_components、easyeda_move_component、easyeda_draw_box |
| 源码、备份和换算 | get_design_source、apply_design_source、easyeda_list_backups、easyeda_restore_backup、unit_convert |
| 当前页查线、菜单查询、导出能力检查、当前页导出 | lceda_check_sheet_wiring、lceda_menu_info、lceda_probe_exports、lceda_export_sheet |
| 原生工程、切页、保存、视图 | lceda_workspace、lceda_sheet_action、lceda_save、lceda_view |
| 原生工程导出 | lceda_native_export |
| 在线库、商城、数据表、模型、库文档 | lceda_library、lceda_part_assets、lceda_library_document |
| 扩展与活动文档 | lceda_bridge_capabilities、lceda_document_state、lceda_document_save |
| PCB 检查、备份与试算 | lceda_pcb_inspect、lceda_pcb_backup、lceda_pcb_route_study |
| PCB 布局、布线、丝印预览 | lceda_pcb_place、lceda_pcb_draw、lceda_pcb_layout、lceda_pcb_silkscreen |
| PCB 写入与核对 | lceda_pcb_apply、lceda_pcb_verify |
| 原理图注释 | lceda_sheet_comment |
| 本地模型库 | lceda_cache_model、lceda_cache_footprint_3d、lceda_local_models |
| PCB 模型与连接器 | lceda_pcb_models、lceda_pcb_bind_catalog、lceda_pcb_bind_3d、lceda_pcb_refit_connector |
| 板框与铺铜区 | lceda_pcb_reframe、lceda_pcb_pour |
| 丝印与图形 | lceda_pcb_align_silk、lceda_pcb_copy_silk、lceda_pcb_trim_silk、lceda_pcb_artwork |

用本地编辑器文件生成[菜单和 API 索引](docs/MENU-API.md)，再用 `lceda_menu_info` 查询名称及当前连接的探测结果。查询文本不会作为命令执行。

运行 `node core/control.mjs lceda_bridge_capabilities` 查询实际连接的扩展版本。0.4.0 保留[旧版原生操作](docs/BRIDGE-030.md)，增加带标签、连接和内容校验的文档接口。布局布线工具可用此接口在服务端热更新。

如果升级后新版显示 connection rejected，而实际连接仍为 0.3.0，说明旧实例占用唯一连接。在空闲时停止本项目的旧服务，在启动服务的 PowerShell 中设置 `$env:EASYEDA_REQUIRE_PCB_BRIDGE='1'`，再运行 `npm.cmd start`。升级模式会先检查协议，旧实例无法抢占连接。看到 awaiting-editor 后，在编辑器的 MCP Bridge 菜单点一次“重新连接”。有未保存的图纸时请勿刷新。系统仍只接受同一配对包的一个连接。

运行 `node core/control.mjs lceda_export_sheet` 将当前页的原生 JSON、SVG、按页计算的 BOM 和网络及 SHA-256 清单保存到 `core/local/exports/` 下的独立目录。可传 `expectDocument` 锁定活动页 UUID。工具前后各读一次源码，发现切页或修改时中止。结果含在线图纸标识，仅供本机使用。整工程 PDF 和跨页 Protel 网表需要独立的原生导出流程。

- `lceda_open_schematic` 返回目标链接和活动页匹配结果。对已打开工程，可用 `lceda_sheet_action` 的 switch 并核对目标页 UUID。
- `lceda_search_parts` 默认读取当前页和可选的 `server/local/library.json` 压缩 LIB 字符串数组。用 `{"keyword":"S9014","online":true}` 查询公开的 JLCPCB 库。按立创 C 编号读件会请求 EasyEDA 库。库存和外部接口可能变化。
- `lceda_place_part` 接受 id、ref、x、y，默认预览。先确认位号和 5 px 网格位置，再提供 apply、expectDocument、expectedHash。几何保护只检查部分冲突，仍需人工或程序检查文字和器件边界。
- 写入用当前页 UUID 做身份校验。整页工具 `apply_design_source` 接受完整源码字符串，只允许 createNew 为 false。先读、比较、备份，再提交。读回成功仍需保存并重开。核心工具的备份位于 `core/backups/`，整页和放件工具备份位于 `server/backups/`，后者使用返回的文件路径恢复。

## 配对与隐私

每台机器各自生成配对材料。不要上传 local、backups、日志或已配对的扩展。发布包只包含模板和打包器。若迁移同机旧版 mcpbridge，可在首次启动前创建根目录 `local/profile.json`，内容如 `{"pairDirectory":"D:/MyBridge/local"}`，指向已有 pair.key 和同版本扩展所在的可信目录。程序检查既有包，拒绝覆盖不一致文件。

本机 HTTP MCP 没有额外的客户端鉴权，同机程序能发起操作。仅在可信设备使用，禁止转发到外网。不要把激活页面视为写入授权。备份可能包括完整图纸。

## 开发

编辑 `core/src` 或 `server/src` 的 TypeScript 文件。查看 generation 增长、lastError 为空且进程和编辑器连接保持不变。修改主机或协议另行处理。运行 `npm test` 执行隔离测试，`npm run check` 离线编译候选版本，`npm run bundle` 从干净的 Git 提交生成 ZIP 与 SHA-256。

核心实现基于 [KfirLevy258/EasyEDA-STD-MCP](https://github.com/KfirLevy258/EasyEDA-STD-MCP/tree/cfc2338646ea94de4a93b366fb6ae2633659a7d3)，保留 [MIT 许可](LICENSE)。本项目独立维护，与嘉立创无隶属关系。
