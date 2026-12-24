# PCB 接口 · 0.4.0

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

检查参考板时先把旧标识映射到目标板的物理脚和网络，再调整方向和位置。未覆盖任意形状板框、复杂阻焊、铺铜重建、全部丝印图元或三维装配。软件检查无法证明实物可插装、电气时序或生产可行性。
