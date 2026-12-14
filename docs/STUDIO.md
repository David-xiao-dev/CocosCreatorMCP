# 1.4.0-alpha.1 使用与验收

2026-12-14 在 Windows 和 Creator 3.8.8 上用独立 test-project 验证。当前有 117 项操作。此版本为本地开发预览，尚未完成全平台真机验收。

## 可复测的游戏交互

在全新的仓库 test-project 安装扩展，打开模板的 main.scene。运行 `npm run demo:interactive` 会创建示例资源并打开交互场景。已有示例时直接打开 MCP_InteractiveDemo.scene。运行 `npm run test:live:studio` 和 `npm run test:live:ui-layout:panel`，查看 artifacts 内的 JSON 和面板截图。脚本复用并关闭自己的预览窗口。

以下为 cocos_execute 的参数，窗口 ID 从 preview.open 的真实结果获取。点击只确认发送，后面的步骤才判断业务结果。

```json
{
  "steps": [
    {"id":"win","op":"preview.open","params":{"testEvidence":false}},
    {"id":"ready","op":"runtime.waitFor","params":{"windowId":{"$ref":"win#/windowId"},"node":"PlayButton","path":"/active","expected":true}},
    {"id":"press","op":"runtime.clickNode","params":{"windowId":{"$ref":"win#/windowId"},"node":"PlayButton"}},
    {"id":"check","op":"runtime.waitFor","params":{"windowId":{"$ref":"win#/windowId"},"node":"Status","path":"/label","expected":"Playing · score 1"}}
  ]
}
```

## 能力和边界

| 操作 | 本次结果及限制 |
| --- | --- |
| scene.create / scene.saveAs | 创建空场景、另存含未保存节点的场景并验证序列化结构。沿用当前场景环境，保留当前窗口，拒绝覆盖。用 scene.open 单独切换。 |
| editor.undo / editor.redo | 实测原生撤销和重做。对比场景内容哈希，仍需确认被撤销的具体修改。 |
| workflow.resume | 实测失败后用 resumeId、failedId 和更正后的 params 续执行并保留前面结果引用。默认预演，确认失败步骤的副作用后才用 dryRun=false。仅限同一场景，内存保留 5 分钟，最多 8 份，每份最多 2 MiB，扩展重载后失效。不会自动撤销写入。 |
| component.batch / render.configure / physics.configure / audio.configure | 测试方向光、刚体、碰撞触发器、音量属性和回读。批处理尝试恢复之前成功的修改，遇到并发冲突停止覆盖。专用配置可补组件，缺失时预演无法校验全部属性。材质用 sharedMaterials 数组和 $asset 引用，尚未全面验证渲染、碰撞或播放效果。 |
| ui.layout / ui.fixLayout | 面板预演、移除预演和真实移除通过。越界节点从 x=700 平移至 590，回读成功。自动调整只支持可通过平移修正的直接 Canvas 子节点，排除 Widget 和父 Layout。 |
| runtime.tree / runtime.assert / runtime.waitFor / runtime.clickNode / runtime.drag | 实测无需测试坐标，点击开始、设置、背包，读取 Status 的文本。断言使用 runtime.inspect 的 JSON 指针。拖动与复杂触控未做实机验收。 |
| ui.hitTest / ui.adaptationTest | 结合中心点、引擎命中及后续 Button 和 BlockInputEvents 候选。实测 960×540、640×920，测试允许 2 DIP 的 Windows 缩放偏差，默认零容差。查看 exactSize 和各目标实际尺寸。复杂裁剪、跨相机与自定义事件拦截仍需游戏侧断言。 |
| ui.capture / ui.compare / runtime.performance | 保留最近 4 张同尺寸预览基线。实测像素变化、帧率、JS 堆和 DrawCall 采样。动画和设备缩放会影响结果。 |
| asset.impact / asset.quarantine / asset.migrate | 实测文本资源隔离后按返回的 restore 参数迁回原址，UUID 保持。隔离仍在 assets 内，移除来源路径，保留文件。字面量扫描不涵盖运行时路径拼接。迁移遇错尝试逆向移动，失败目标需人工核实。 |
| script.diagnose / script.fix | 实测 Creator 内置 TypeScript 5.8.2 单文件转译、唯一文本替换和 asset.restore。可尝试自动补部分缺失标点，需诊断清零。跨文件类型检查和业务逻辑修复仍需独立测试。 |
| prefab.nesting | 只读嵌套引用、挂载数量和属性覆盖路径。未提供复杂变体重写。 |
| animation.graph / animation.bind / spine.control | 提供运行中状态及混合权重读取、变量设置、模型剪辑绑定和槽位附件切换。二进制资源尝试读取运行库提供的版本。完整动画图创作和复杂蒙皮样例尚未验收。 |

## 构建复测

用 build.start 指定已保存的 scenes 和 platform，轮询 build.status 到 success 后用 build.artifacts 检查。非 Web 平台跳过文件系统链接并列出 skippedLinks。只在 Web 使用 build.preview。

| 平台 | 本次实际结果 |
| --- | --- |
| web-mobile | 35 个文件，在构建产物窗口断言 TestPanel 激活 |
| android | 导出成功，使用 JDK 17、Gradle 8.11.1、NDK 23.2 编译出 25,960,068 字节的 arm64 Debug APK。ADB 未列出设备 |
| wechatgame | 39 个文件，检查 game.js 和 game.json，未在微信开发者工具或手机运行 |
| bytedance-mini-game | 38 个文件，检查 game.js 和 game.json，未在抖音开发者工具或手机运行 |
| ios | 仅在 Windows 检查平台插件与配置，尚未在 macOS 和 Xcode 上构建签名 |

Android 通过源码仓库命令 `npm run android:debug -- <runId> <工程路径>` 编译并校验 Debug APK。需要已导出的 Android 工程、运行中的 Creator、已安装的 Gradle、Java、SDK 和 NDK。该命令会在导出工程中运行 Gradle，只对可信工程使用。额外指定第三个参数设备序列号时才会执行 ADB 安装、启动和 5 秒后的进程检查。已有同包名应用时不自动卸载或覆盖。此设备分支尚未验证，不能证明完整游戏功能或发布签名。
