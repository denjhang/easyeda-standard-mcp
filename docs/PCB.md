# PCB 接口 · MCP 0.5.0 / Bridge 0.4.0

标准版 6.5.61 已验证从原理图转换的矩形双层板。扩展负责识别文档、拒绝过期写入、原位应用和发出保存命令。位姿计算、布线、丝印、备份与回读检查都在本机服务上运行，可随工具更新。首次从旧桥升级需更换本机配对包，之后组合现有接口不需要重复导入。

## 操作顺序

1. 在原理图 Alt+U 创建或更新目标 PCB。先核对变更，再切到对应的持久 PCB 标签。服务不会新建工程、板框、元件或独立焊盘。
2. 调用 `lceda_bridge_capabilities`，确认 `pcbProtocol=true`。调用 `lceda_document_state` 和 `lceda_pcb_inspect`，后者传 `{"detail":true}`。核对实际标题、板框、封装、网络、会话和标签。未返回原生 UUID 的板会绑定当前标签实例。坐标每单位 0.254 mm。
3. 从检查结果取 `title` 和 `digest`，后者作为 `expected`。下表工具都需要这两个参数。预览输入以 mm 为单位，从板框左上角向右和向下计算。顶层 1、底层 2。
4. 审核当前预览的 `source`、`preview`、`changes` 和 `support`。将同一标题、原摘要和 `previewToken` 传给 `lceda_pcb_apply`。默认只检查，明确传 `apply=true` 才写入。一次只能保留一个预览，有效期十分钟。重载、切换文档或修改后应重新预览。服务先在本机 server/backups 写入并核验备份。
5. 回读实际结果。标准版可能重排对象和取整坐标。按对象 ID 对齐后，仅已知几何字段允许 0.001001 原生单位的数值差异，允许空的文字镜像位规范化为 0。脚号、文字、网络、面和其他字段仍需匹配。遇到结果不确定先回读，切勿自动重试。
6. `lceda_document_state` 返回的最新 `identity` 和 `revision` 用于 `lceda_document_save`，同样需要 `apply=true`。保存命令不证明云端持久化。复查未保存标记，按需重开核实。用 `lceda_view` 的 `fitview` 和 `checkDRC` 观察原生结果，传入 `expectDocument=target.id`。

| 工具 | 附加参数与范围 |
|---|---|
| lceda_pcb_backup | 只保存本地备份 |
| lceda_pcb_route_study | plan 中的 layout 给出每个封装的 ref、x、y、cw、flip。只试算，检查 failed 和 planesDeferred |
| lceda_pcb_place | moves 为位号、原点 at、顺时针 cw、镜像 flip、相对文字中心 label。只处理未布线板。翻转和旋转限部分无 3D 模型的方形或圆形通孔封装 |
| lceda_pcb_draw | operations 可添加现有网络的水平、竖直或 45 度走线、双面接通的过孔和非金属化机械孔 |
| lceda_pcb_layout | layout 同时包含 moves 与 operations，要求所有转换封装和全部网络连通 |
| lceda_pcb_silkscreen | labels 生成顶层可编辑文字。仅支持大写拉丁字母、数字和常用标点。校验板边、焊盘、孔和部分原有丝印的间距 |
| lceda_pcb_verify | 对比当前摘要与可选的 footprintDigest。写后采用实际回读的摘要 |

## 丝印示例

下例为预览参数片段。指定 anchor 时 at 是从物理焊盘到文字中心的偏移量。未指定时 at 是板内坐标。replace 可传原独立文字的 id 和 text，不能借此更改封装内的文字。

```json
{
  "labels": [
    {"text":"SCK","anchor":{"ref":"J1","pin":"2","net":"SCK"},"at":[0,4],"cw":90,"height":1.1,"stroke":0.16},
    {"text":"IO BOARD R2","at":[27,8],"height":1.5,"stroke":0.22}
  ]
}
```

检查参考板时先把旧标识映射到目标板的物理脚和网络，再调整方向和位置。

## 本地标准库和 3D 装配

1. 先查 `lceda_local_models`。缺少完整元件时用 `lceda_part_assets` 传入料号和 `download=true`，需要重新下载时再传 `refresh=true`。已有封装或模型标识时可用 `lceda_cache_footprint_3d` 或 `lceda_cache_model`。单独的网格不含符号和焊盘。
2. 完成安装后在仓库根目录运行 `npm.cmd run models`。打开 `server/local/model-library.html` 离线浏览。页面会嵌入本机网格，索引可含装配位号。首次使用时库为空，本地文件不随工具发布。
3. 用 `lceda_pcb_models` 读回绑定。以已校验的通孔封装缓存预览 `lceda_pcb_bind_catalog`，或用指定备份中的匹配模型预览 `lceda_pcb_bind_3d`。先核对脚距、排距、1 脚方向和安装面，再调整允许的偏移。板下插针和板上插座分别核对伸出方向。连接器换型优先在原理图完成，再同步到 PCB。使用 `lceda_pcb_refit_connector` 前核对其适用范围、每个焊盘的网络和既有布线。

## 板框、铺铜和丝印

用最新的 `title` 和 `expected` 预览，复核后通过 `lceda_pcb_apply` 写入并回读。重新定框 `lceda_pcb_reframe` 可能清除走线和过孔，操作前先备份并确认删除清单。用 `lceda_pcb_pour` 创建铺铜区域后，在编辑器按 Shift+B 重建，检查孤岛、焊盘连接和 DRC。

用 `lceda_pcb_align_silk` 调整既有标注。复制或修剪获准使用的矢量图形时，先核对独立子路径。`lceda_pcb_artwork` 可将多条轮廓合成一个顶层图形。写后检查板边、焊盘、重复位号和生产丝印。

离线辅助函数 `server/src/specctra.ts` 中的 `exportDsn` 可为无机械孔、无铺铜区的矩形双层板生成 DSN。焊盘按矩形包围盒处理，已有走线不会自动导出，要保留的线段须通过 `fixed` 指定。该函数未注册为 MCP 工具，不包含 SES 回写。

软件检查无法证明实物可插装、电气时序或生产可行性。
