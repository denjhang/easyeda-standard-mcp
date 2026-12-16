# 标准版菜单、扩展 API 和 MCP 的调用范围

本文记录 0.2.0 的调查过程。当前版本已完成协议升级，实际使用见 [0.3.0 操作和验证记录](BRIDGE-030.md)。

## 在本机复查

准备同一版本的标准版网页入口和主脚本，本地文件名分别为 `editor.html` 和 `main.min.js`。在仓库根目录运行以下命令。版本号应与页面实际版本一致。

```powershell
node server/analyze-menus.mjs .\private\editor 6.5.61
node core/control.mjs lceda_probe_exports
node core/control.mjs lceda_menu_info
```

通过 MCP 调用 `lceda_menu_info` 时可传 `{"query":"Netlist","limit":20,"offset":0}`。查询同时列出界面命令和扩展 API 两列结果，两列分别分页。遇到版本不符时停止并重建索引。搜索参数只用于本地字符串匹配。

分析程序以 TypeScript 解析压缩脚本的语法树，不执行脚本，不联网。它提取 HTML 的 cmd 属性，查找含有 file_save 与 export_easyEDA 的分发分支，再识别 Netlist 和 export 所在的参数分支。它还检查 extendApi 的对象、直接注册的函数和一组循环生成的变换方法。输出只含标识、分发分类、版本及文件摘要，保存在被 Git 忽略的 `core/local/menu-index.json`。网页版源码、项目文件、连接材料和索引均不进入发布包。

## 6.5.61 实测范围

2026-12-16 的本地样本含 370 个不同的 cmd 标识和 59 个静态识别的扩展 API 名称。133 个菜单标识直接匹配分发分支，117 个匹配带参数分支。其余 120 个包括菜单容器、局部窗口操作及尚未确认的分发方式。数量包含其他文档类型。命中分支不能说明当前图纸可执行，也不能说明执行已完成。

| 用途 | 网页中的入口 | 完成判据和限制 |
| --- | --- | --- |
| 当前页源码和预览 | getSource 的 compress、json、svg | 配对桥已实测。导出前后源码一致，检查 UUID 和本地文件摘要 |
| 整工程读取 | getActiveProjectSchCompressStr、getActiveProjectAllSchJson | 当前桥拒绝前者。后者仅静态识别。需核对页数、各页 UUID、顺序及数据完整性 |
| 原生 JSON | export_easyEDA | 原理图调用整工程序列化。用包含所有子页的文件验证 |
| Protel 与 LTspice | Netlist(protelPrj)、Netlist(spiceDoc) | 前者对整工程分组，后者仅当前页。核对物理引脚，不能混用范围 |
| PDF | export(filePdf) | 此命令打开设置窗口。需核对导出方式、页序和下载结果 |
| 新建子页 | new_schematic | 受工程上下文和权限影响。确认新页所属工程并核对持久化后的 UUID |
| 改名与排序 | rename_schdoc、schdoc_moveForward、schdoc_moveBackward | 改名依赖目标 UUID，排序依赖页签元素和相邻位置。需重新读取页序和未保存标记 |
| 保存 | file_save | 有权限和异步处理。单次调用返回不能证明云端保存成功 |
| 库与 BOM | findLibs、lib_place、export_bom | 需区分打开窗口、选中元件、实际放置和文件落盘 |

使用 `lceda_probe_exports` 在真实活动页做只读检查。主机直接拒绝工程读取和没有 cmd 的 doCommand 探测，返回 `Unsupported editor command`。探测未触发任何菜单。源代码复核也确认配对扩展只接受心跳、getSource 和 applySource。更新业务工具可以立即组合这三种调用，不能扩展浏览器端允许的命令范围。

## 0.2.0 时规划的实现顺序

1. 对只依赖当前页数据的功能继续使用服务端热更新。成功标准包括进程和连接保持、热加载代数增长、错误为空，以及真实活动页回读符合预期。
2. 如果将来升级同一个桥的协议，先增加受限的只读能力协商、工程清单和全图读取。旧版不认识的新能力须明确报告不可用，不能静默转用系统鼠标。现有安装保持原样。
3. 再为导出增加固定操作，按工程、目标页、格式和范围校验。返回文件或进度，最终核对真实文件。不要接受任意脚本、任意菜单字符串或页面选择器。
4. 保存、切页、改名和排序分别实现。写入前检查文档身份、未保存状态及备份，写后回读并重开验证。避免用未保存图纸做实验。
