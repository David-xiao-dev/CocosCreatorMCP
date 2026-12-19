# 精简 MCP 使用方式

默认仅暴露 `cocos_status`、`cocos_catalog`、`cocos_execute`、`cocos_observe`。原来的单工具模式使用 `--tools legacy`。

1. `cocos_status` 核对 Creator 版本、目标项目和控制开关。
2. `cocos_catalog` 搜索领域或操作；传 `op` 或 `ops:["asset.graph","animation.inspect","build.start"]` 一次获取最多 12 项准确 JSON Schema。不要同时传 op/ops。
3. `cocos_observe` 调用只读操作；写操作必须走 `cocos_execute`。
4. 编辑后读取状态，布局任务截图，最后显式保存。

例如先查询 `node.create`、`node.inspect` 和 `property.set` 的 schema，然后批量创建并修改节点：

```json
{
  "steps": [
    { "id": "create", "op": "node.create", "params": { "name": "Player" }, "output": "none" },
    { "id": "rename", "op": "property.set", "params": {
      "uuid": { "$ref": "create#" }, "path": "name",
      "dump": { "type": "String", "value": "PlayerReady" }
    } },
    { "id": "check", "op": "node.inspect", "params": { "uuid": { "$ref": "create#" } }, "fields": ["/name/value"] }
  ],
  "dryRun": false
}
```

`{$ref:"stepId#"}` 引用完整结果，`{$ref:"stepId#/path"}` 使用 JSON Pointer 访问结果字段。只能引用前面的步骤；即使该步骤 output=none，内部仍保留其完整结果供后续引用。真实调用时不要把“可能的返回结构”当成已知，先查工具说明或读取结果。

批量是编辑器队列中的一个请求，其他批量不会插入其中。所有步骤的固定参数及引用方向先预检查；引用解析后的类型在各步骤执行前再检查。人工界面操作仍可能改变状态，因此这不是编辑器锁，也不是事务。

失败返回 `failed`、已完成 `steps` 和 `skipped`，前面修改仍保留。`dryRun` 检查计划参数、引用方向和已知目标权限。执行时会重新校验解析后的值和当前权限。预演无法证明未来引用值正确或操作一定能成功。

## beta.1 持久任务

在已保存的普通项目场景中，向 `cocos_execute` 传入下列参数。持久化默认关闭，短批次继续使用内存断点。顶层 `dryRun:true` 不会创建任务或场景备份。

```json
{
  "persistent": true,
  "steps": [
    {"id":"backup","op":"scene.checkpoint"},
    {"id":"create","op":"node.create","params":{"name":"Inventory"},"output":"none"},
    {"id":"inspect","op":"node.inspect","params":{"uuid":{"$ref":"create#"}},"fields":["/name/value"]},
    {"id":"save","op":"scene.save"}
  ]
}
```

1. 用 `cocos_observe` 调用 `workflow.history`。按 state、offset 和 limit 筛选，或传 taskId 查看步骤及尝试次数。超时后可先查 `operation.status` 取 taskId。重启后用历史记录中的 requestId 定位。
2. 取消时单独用一个非持久批次执行 `workflow.cancel` 并传 taskId。排队任务直接取消，运行中的原生调用返回后才会停止。已写入的内容保留。
3. 用普通批次单独执行 `workflow.resume`，参数为 `{"taskId":"任务 UUID","dryRun":true}`。检查 canResume、conflicts、missing 和下一步 next。用 inputs 按步骤 ID 补传完整参数，可用 params 修正下一步。此处 dryRun 放在步骤 params 里。确认后设置为 false，届时会再次核对权限和场景内容。
4. started 缺回执会标成 unknown，禁止自动重放。检查场景、磁盘和资源后另建仅包含剩余工作的批次。已完成但没有保留的原始输出需要重新读取并替换相应引用。
5. `scene.restore` 接受 checkpointId、全新的 db://assets/...scene 地址 url 和 dryRun，默认预演。执行后不会切换场景。先核对 references 和 backups，再按需单独使用 prefab.restore 或 asset.restore。不能直接拿结构快照恢复。
6. `workflow.cleanup` 可按 taskId 或 retentionDays 选择要清理的记录，保留期默认 30 天，每次调用可指定 1 至 3650 天。默认只预演，不做后台清理。活跃任务、unknown 和损坏的记录会跳过。场景和资源备份不会随任务删除。

任务记录在项目 local/cocos-mcp/tasks 下。只保留部分操作参数和结果，通用脚本、消息、截图等不进入任务日志。场景检查点在 local/cocos-mcp/scene-checkpoints 下，含完整序列化内容，可能包含项目私有数据。每条本地记录最多 32 MiB。项目路径或 UUID 变化、记录损坏、版本不兼容时停止恢复。大场景与大型依赖的摘要计算会增加持久任务耗时。

## alpha.5 验收与迁移

在上例的 `check` 后加入以下步骤，只在回读名称相等时保存。标量可为字符串、数字、布尔值或 null。缺字段会报引用路径错误。字符串和数字之间不会自动转换。`gte` 和 `lte` 仅接受数字，包含边界。

```json
[
  {"id":"verify","op":"workflow.assert","params":{"actual":{"$ref":"check#/name/value"},"operator":"equals","expected":"PlayerReady"}},
  {"id":"save","op":"scene.save"}
]
```

### v1.8.0 展示台与运行时采样

默认工具仍为四个。模型与画面检查用 cocos_observe，修改、开启采样和真实输入用 cocos_execute。调用顺序由项目选择。参数签名可通过 cocos_catalog 的 brief 查询。

| 操作 | 用法 |
| --- | --- |
| render.model | 指定 asset。GLB 和 glTF 2.0 返回网格、槽位、骨骼、剪辑和问题。FBX 仅查询导入子资产。完整子资产和依赖列表用 detail=full。 |
| render.inspect | 传 windowId、node 和 camera，读取实际渲染器、共享材质、相机可见层和视锥。遮挡、颜色效果需要另用 ui.image 或 ui.compare 检查。 |
| render.material | 针对独立 .mtl 第一通道已有的数值、布尔或十六进制颜色参数。默认指定 node、slot、asset 和新 url 创建副本。shared=true 时只传源资产和修改项，先检查 users。预演后用 expectedRevision 和 dryRun=false 应用。共享修改有 asset.restore 备份，副本绑定有场景检查点，恢复场景不会删除新资产。 |
| animation.createGraph | 指定两个已导入的剪辑 idle、use 和新的 .animgraph 路径 url。默认使用布尔变量 use，duration 控制两向过渡。预演通过后再传 dryRun=false。已有图不会被覆盖。animation.graph 可以查看运行时状态与修改变量。 |
| runtime.monitor | 指定运行窗口和物理节点。dimension 取 3d 或 2d，另可指定 controller 和 audio。返回 id 后可以立即进行真实交互。 |
| runtime.recording | 用 windowId 与 id 查询采样进度。默认只取首末样本、事件和汇总，samples=true 返回时间线。时间窗结束自动移除本次监听，重开窗口或开始下一轮后旧记录失效。 |

在样例中点击 Examine relic 进入展示台后，可用以下批次。示例窗口号要替换为本次预览的 windowId。

```json
{
  "steps": [
    {"id":"start","op":"runtime.monitor","params":{"windowId":6,"node":"Gallery/Relic","controller":"Gallery/Relic/Spin","audio":"Gallery/Relic","durationMs":5000}},
    {"id":"try","op":"runtime.clickNode","params":{"windowId":6,"node":"Canvas/Exhibit/Try"},"output":"none"},
    {"id":"drag","op":"runtime.drag","params":{"windowId":6,"node":"Canvas/Exhibit/Turn","to":"Canvas/Exhibit/Right"},"output":"none"},
    {"id":"read","op":"runtime.recording","params":{"windowId":6,"id":{"$ref":"start#/id"}}}
  ]
}
```

首次查询可能仍在采样。用返回的 id 再查，检查 done、reason、dropped 和接触对象。physicsUpdates 统计引擎的 AFTER_PHYSICS 回调次数。声音播放证据来自 AudioSource，无法测量扬声器输出。

### v1.7.0 工程诊断和场景分页

以下参数可通过 cocos_observe 调用。用 cocos_catalog 查询完整参数。组件批次最多 100 项，场景和诊断每页最多 500 项。

```json
{"op":"scene.tree","params":{"fields":["name","active"],"limit":100}}
```

保持 uuid、fields 和 since 不变，用 next 作为 cursor 读完所有页。保存 revision，下次用 since 只取变化。按 uuid 更新 nodes 中的行，按 removed 移除节点，再用 parent 和 index 重建顺序。首次读完再切换基线。最近 6 个快照保留在内存中。切换场景、重新编译或导入资源后需要从第一页重读。撤销造成的可见字段变化也会改变版本。仅传 uuid 或空参数仍使用旧的嵌套结构。

```json
{"op":"component.properties","params":{"valuesOnly":true,"batch":[{"node":"Canvas/Inventory/Coins","component":"cc.Label","names":["string"]},{"node":"Canvas/Inventory","component":"InventoryActions","names":["caption"]}]}}
```

```json
{"op":"script.diagnose","params":{"mode":"project","asset":"db://assets/InventoryActions.ts","limit":10}}
```

省略 mode 保留单文件快速转译。工程模式读取 tsconfig 和 Creator 声明，不生成 JS。asset 可省略，指定时附关联文件和注册证据。通过 detail=full 读取完整方法和引用列表。环境缺失、注册异常和编译日志要分别检查。耗时任务可传自选 UUID 作为 jobId，再通过另一批次单独执行 project.cancel 并传相同 jobId。可设置 timeoutMs。

project.validate 按已保存文件检查场景、Prefab、类、事件和资源。按需传 asset、limit 与 cursor，检查 skipped 和 scope。动态加载候选需要人工确认。诊断翻页会重新检查摘要，工程发生变化时从头查询。

用 cocos_execute 的 script.fix 传 mode=project、asset、expectedRevision 和 replacements，先保留 dryRun=true。检查 patch、review.affected、review.canApply，完整源码用 output=full。应用时加入 expectedProject，取值为预演的 review.expectedProject。序列化字段结构变化需自行迁移，写入成功后重新诊断并验证注册和运行时行为。旧版文件模式只检查转译。工程预检和场景恢复不提供跨文件事务。

### v1.6.0 按需读取

- 查询 `cocos_catalog` 时加 `brief:true` 只列操作名。搭配 op 或 ops 返回简版参数签名，问号表示可选。省略 brief 可查看完整约束和默认值。
- `cocos_execute` 可传 `reply:"last"`，只显示最后一个已完成步骤的结果和输出警告，仍保留失败步骤、跳过项、恢复编号和请求编号。中间结果可继续通过 $ref 使用。需要多个步骤的原值时用默认 all，并对各步设置 fields 或 output。operation.result 仅短期保留特定操作的标识，无法补取任意原始数据。
- `cocos_observe` 可用 fields 精确选取 JSON 指针或用 `detail:"full"` 查看原始结果。摘要省略 ui.design 的完整节点计划、ui.hitTest 的逐点采样、preview.status 的普通日志，业务检查按输入顺序返回实际值。要求日志时注意 droppedLogs 和 omittedLogs。
- `runtime.properties` 通过 windowId、node、component 和 fields 一次读多个字段。组件可以声明 `static readonly mcpFields = ['coins','potions']`，否则读取 Creator 的序列化字段列表。只允许自有数据和有限深度的 JSON，不执行 getter、方法、任意表达式或原型链读取。
- `runtime.assert` 和 `runtime.waitFor` 可用 checks 同帧检查多个节点。指定 component 时 path 指向公开字段，否则沿用 runtime.inspect 的路径。数值 from 表示以初值计算增量，tolerance 为绝对容差。等待时设置 stableFrames。失败后在原窗口调用 ui.image 并传 failureId 取最近四张失败截图之一。
- runtime.performance 的 warmupMs、durationMs 和 intervalMs 控制本地采样，samples=true 附带原始序列，缺失指标为 null。预览 query 用于测试参数，避免放入凭据。

以下为 `cocos_execute` 示例，窗口编号取自预览结果。MCP 支持自由组合操作，业务状态、点击顺序和通过条件由调用者决定。

```json
{
  "reply": "last",
  "steps": [
    {"id":"before","op":"runtime.properties","params":{"windowId":6,"node":"Canvas/Inventory","component":"InventoryActions","fields":["coins"]}},
    {"id":"buy","op":"runtime.clickNode","params":{"windowId":6,"node":"Canvas/Inventory/Buy"}},
    {"id":"verify","op":"runtime.waitFor","params":{"windowId":6,"node":"Canvas/Inventory","stableFrames":3,"checks":[
      {"component":"InventoryActions","path":"/coins","from":{"$ref":"before#/values/coins"},"expected":-100},
      {"component":"InventoryActions","path":"/saved","expected":true},
      {"node":"Canvas/Inventory/Coins","path":"/label","expected":"150"}
    ]}}
  ]
}
```

### v1.5.0 UI 操作

通过 `cocos_execute` 对 `ui.design`、`ui.list`、`ui.fixLayout` 先预演再应用。使用 `cocos_observe` 读取 `ui.theme`、`ui.capture`、`ui.compare` 或 PNG 图像 `ui.image`。截图不进入批次。示例参数和恢复步骤见 [UI 指南](UI-LAYOUT.md#可编辑背包)。

批次内 `ui.compare` 和 `ui.adaptationTest` 返回 `passed=false` 时，即使隐藏输出也会停止，返回 `isError` 和 `ASSERTION_FAILED`。原有仅采集差异的批次可在对应步骤与 `op` 同级加 `"onCheckFailure":"report"`，调用方仍需检查 `failedChecks`。其他操作和执行异常不能忽略。单独用 `cocos_observe` 调用 `ui.compare` 仍返回诊断数据。构建状态为 waiting 或 processing 时继续轮询。

## 超时及续执行

拿到错误里的 `requestId` 后，用 `cocos_observe` 调用 `operation.status`，再按同一 ID 查询。

```json
{"op":"operation.result","params":{"requestId":"原请求的 ID"},"detail":"full"}
```

- `state` 表示结果可用性。pending 时稍后查询，completed 可读取，truncated 仅保留部分步骤，unavailable 时检查 reason 和实际工程。操作成败看 `operationState`，警告见状态查询的 `outcome`。
- 缓存只取指定操作的 UUID、资源 URL、runId、失败步骤、检查数量和 resumeId 等信息。脚本内容、通用消息结果和截图不进入结果缓存。每条最多 64 KiB，共 4 MiB，最多保留 5 分钟，操作历史最多 200 条。编辑器或扩展重启会清空。
- 在历史内重复提交相同 ID 会被拒绝。再次调用 MCP 工具通常会产生新 ID。旧客户端若未提供 ID，先核对场景、资源和调用日志。客户端和扩展应一起升级，旧扩展不识别新字段及新操作。
- 有 `resumeId` 时先核实失败步骤有无部分写入，再用 `workflow.resume` 传入 `resumeId`、`failedId` 和可选替换参数 `params`。默认预演，确认后指定 `dryRun:false`。断点最多 8 个，单份 2 MiB，5 分钟内限同一场景。失败后检查新的断点。

## 面板权限

暂停编辑会阻止写操作。开启所见即所得时，使用节点、UI 和预制体专用操作。普通资源按源路径和目标路径检查，原始场景和预制体写入受限。快速面板的业务脚本开关允许写入脚本资源及使用 `script.fix`，默认关闭。脚本可在工程内执行，路径检查无法判定代码用途。`editor.request` 和 `editor.script` 需要关闭所见即所得且启用高级接口。关闭所见即所得后沿用原有资源写入权限。演示生成脚本依赖高级接口和原始场景写入，只在可丢弃工程运行。

结果默认 summary；`output=full` 获取原始结果；`fields` 只返回指定 JSON Pointer；`output=none` 不返回数据。错误投影会返回 outputWarning 和摘要，仍明确说明操作已完成，避免误重放。

截图使用 `cocos_observe` 的 `editor.screenshot`，会返回真正的 MCP 图像内容；不允许将截图塞入批量 JSON。检查器 dump 若摘要省略了关键属性，应按需 fields/detail=full 获取，不能猜测属性类型。

`scene.snapshot` 仅在扩展内存保留最多 8 份结构/变换/部分 UI 属性，`scene.diff` 比较差异；这些不是完整序列化或备份。`scene.validate` 当前只检查重复同级名称和零 UI 尺寸。
