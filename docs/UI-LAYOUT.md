# UI 自适应布局

0.8.0 在 `ui.build` 的 JSON 层级生成之外，增加了一个紧凑的 `ui.layout` 操作，用于配置 Creator 3.8.8 的常用 UI 自适应组件。一次调用只带目标节点、组件和语义属性，适合让 Codex 先预检查再批量应用，避免模型重复读取低层检查器 dump。

支持的组件和主要字段如下：

| 组件 | 语义字段 |
| --- | --- |
| `widget` | `alignTop`、`alignBottom`、`alignLeft`、`alignRight`、`alignHorizontalCenter`、`alignVerticalCenter`、`top`、`bottom`、`left`、`right`、`horizontalCenter`、`verticalCenter`、`absolute*`、`alignMode`、`target` |
| `layout` | `type`（`NONE`/`HORIZONTAL`/`VERTICAL`/`GRID`）、`resizeMode`、`cellSize`、`startAxis`、四向 padding、`spacingX/Y`、排列方向、`constraint`、`constraintNum`、`alignHorizontal/Vertical` |
| `scrollView` | `content`、`horizontal`、`vertical`、`inertia`、`elastic`、`brake`、`bounceDuration`、`cancelInnerEvents` |
| `mask` | `type`、`inverted`、`segments`、`alphaThreshold` |
| `safeArea` | `symmetric` |
| `blockInputEvents` | `enabled` |

`ensure` 会在目标节点缺少组件时通过 Creator 原生 `component.add` 补齐；`configure` 默认也会补齐，传 `ensure:false` 可改成缺失即报错。`target` 和 `content` 可以填写 UUID、项目层级路径或 `{$node: ...}`，由统一节点解析器检查歧义和编辑器辅助节点。枚举名称由已安装组件的检查器 `enumList` 转换为 Creator 内部值，修改后再次读取组件 dump 验证；失败时沿用组件属性工作流的恢复策略。`remove` 会检查组件已经消失。

示例：

```json
{
  "action": "ensure",
  "node": "Canvas/MainMenu/Panel",
  "component": "layout",
  "properties": {
    "type": "VERTICAL",
    "resizeMode": "CHILDREN",
    "paddingLeft": 24,
    "paddingRight": 24,
    "spacingY": 12
  }
}
```

滚动列表通常先用 `ui.build` 创建 Viewport、Content 和列表项，再用一次 `ui.layout` 将 ScrollView 的 `content` 指向 Content，并给 Content 配置 `layout`。这项操作不会替项目创建业务数据、复用池、滚动条贴图或按钮事件；这些对象仍应由模板/脚本或后续专用工作流提供。组件修改不会自动保存，保存仍是显式的 `scene.save`。

Windows + Creator 3.8.8 的实时检查覆盖 Widget 锚点、Layout 纵向/子节点自适应、ScrollView 内容引用、Mask/SafeArea/BlockInputEvents 补齐、dryRun 和删除清理。该验证证明编辑器状态和序列化入口可用，不等于所有设备比例、SafeArea 组合或最终屏幕像素都已视觉验收。跨分辨率的实测范围见 [v1.5.0 验收记录](versions/v1.5.0.md#验收记录)。

## 可编辑背包

[样例标注](../examples/inventory/design.json) 使用 1280×720 设计尺寸。路径相对于根节点，父节点排在子节点前，矩形 x、y 从各自父节点左上角量起。导入器换算到居中锚点和向上的 Y 轴。根节点应挂在尺寸匹配的 Canvas 下。多个活动 Canvas 时明确指定 parent UUID。

1. 用 `ui.theme` 检查颜色、系统字体名和字体资源。系统字体不会验证本机安装情况。用 `ui.design` 传入标注，默认只预演。纯图片需先由模型或人工补充矩形与内容。检查 missing、conflicts、changes，置信度低于 0.8 的标注需要复核。
2. 确认后设 `dryRun:false`。初次完整导入，后续可用 `select:["Coins"]` 只更新指定路径。保留人工增加的子节点。冲突项与关联层级需要先处理，删除仅列入计划。导入记录在工程 `local/cocos-mcp/designs`，缺失时已有同名节点按冲突处理。
3. 按 [列表参数](../examples/inventory/items.json) 调用 `ui.list`，在空容器创建 ScrollView、带 Mask 的 View、Content、单项 Prefab 和实例。确认预演后传 `dryRun:false`。已占用的容器和资源不会被覆盖。列表为固定行高，最多 80 项，不自动同步旧列表。恢复场景不会删除新建的 Prefab。
4. `ui.validate` 的文本截断为字体估算。开启 overlaps 后潜在输入阻挡与普通装饰重叠分开报告。面板可定位问题，在超出画布的项目旁预演并应用修正。调用 `ui.fixLayout` 时先检查 old、next 和 affected，再带上 `expectedRevision` 和 `dryRun:false`。仅支持简单位移、单侧绝对 Widget 边距和简单 Layout 间距。写入前留检查点，失败后按返回的 checkpointId 用 `scene.restore` 生成新场景。
5. 确认编辑器回读后显式 `scene.save`，打开 `preview.open` 并设 `fitViewport:true`，等待游戏就绪。用 `ui.adaptationTest` 传入 sizes 和 nodes。目标可写成 `{"node":"Canvas/Inventory/Buy","require":"clickable","minHeight":32}` 或 `{"node":"Canvas/Inventory/Coins","require":"visible"}`。核对每个 actualSize。可见性和命中是中心与边缘采样，真实点击还需用 `runtime.clickNode.verify` 检查状态变化。
6. 用 `ui.capture` 保存内存基线，或给 `ui.compare` 传工程内同尺寸 PNG 的 reference。可选 node 对投影矩形裁剪。忽略区 ignore 使用裁剪后图像左上角为原点的整数像素。传 `heatmap:true` 获取 heatmapId，在原预览关闭前用 `ui.image` 取图。内存基线和热图分别仅保留最近四份。
