# Worktree Desk · Flutter macOS

Flutter 原生桌面界面，复用已有 Node/Git 服务的仓库身份检查、只读权限、预览确认、执行前状态复核和写入队列。没有 WebView，不会打开浏览器；无需模型接口和云服务。

## 使用

双击项目根目录的 **Worktree Desk Flutter.app**。应用内置 Flutter 引擎、已编译的 Dart 界面和 Node 环境，可移到“应用程序”目录。当前构建面向 Apple 芯片 Mac，最低 macOS 13；采用本机签名，尚未做面向其他 Mac 分发的 Apple 公证。

- 启动时检测 Git（2.31+）；缺少 Git 时可点击“安装 Git”打开 Apple 官方安装窗口，完成后自动继续。下载和系统确认需由用户完成；检测本身不会触发安装弹窗。
- 左侧选择或添加本地 Git 仓库；新添加的仓库默认只读。
- 中间脑图支持拖拽、缩放、自动排列、右键菜单、磁吸和布局保存。
- 点击工作树查看暂存／未暂存差异；在启用管理后，创建、暂存、提交、快进合并和移除都需先预览并确认。
- 外观支持五套预设、自定义颜色、节点和连线样式；未保存预览可取消。
- PDF 按全部节点导出，通过 macOS 保存窗口选择文件位置。
- ⌘O 添加仓库，⌘R 刷新，⌘0 适应画布，⌘Q 安全退出。关闭红色按钮同样安全退出。

## 数据与原版

新版数据位于 `~/Library/Application Support/Worktree Desk Flutter/`。默认构建和分享版均不包含个人设置，首次启动为空白。仅在制作自己的迁移版本时，可以显式运行 `npm run mac:build -- --include-local-settings`：首次启动导入旧版仓库列表、位置、名称、外观和来源记录，管理权限统一设为只读；这样的个人版本不要分享。已有新版设置永不被导入覆盖。原版 `.worktree-desk` 目录和 `Worktree Desk.app` 保留。两个版本的后续布局与设置独立，Git 仓库仍是磁盘上的同一份；操作仓库时只使用一个管理器。

服务随机选择本机端口，仅监听 `127.0.0.1`，保留会话凭据、Host/Origin 校验和实例退出校验；独立锁避免同时启动两个新版服务。窗口退出时先请求服务安全退出；即使桌面进程意外结束，后台也会等待正在执行的 Git 操作结束再退出。

## 构建

已验证环境：Apple 芯片 Mac、Flutter 3.47.4 / Dart 3.13.3、Node 22.23.2，无第三方 Flutter 插件。需要 Apple 命令行开发工具（`xcode-select --install`）、[Flutter SDK](https://docs.flutter.dev/install/manual) 和 [Node 官方 macOS arm64 二进制包](https://nodejs.org/dist/v22.23.2/)。将解压后的 Node 的 `bin` 目录加入 PATH，并保留同一目录层级中的 LICENSE。

在全新克隆的项目中，无需复制作者的 `runtime/` 或 `.tooling/`。构建会打包当前运行脚本的 Node；为保证独立运行，它会拒绝依赖 Homebrew 等额外动态库的 Node。若 Node 的许可证在其他位置，设置 `NODE_LICENSE` 为该版本的完整 LICENSE 文件路径。

Flutter SDK 优先使用 `FLUTTER_ROOT` 指定的位置，其次是项目的 `.tooling/flutter`，最后查找 PATH 中的 `flutter`。在项目根目录执行：

```sh
npm ci
npm run mac:build
```

构建脚本先编译已有 TypeScript 服务，然后生成 Dart AOT `App.framework`，用 Swift/AppKit 宿主加载 Flutter 引擎，最终打包自包含 `.app`。它使用 Apple 命令行工具直接编译宿主，不要求安装完整 Xcode。只有带本项目来源标记的同名旧构建才允许被替换。可通过 `npm run mac:build -- --output /目标目录/WorktreeDesk.app` 指定其他输出位置。

分享给其他 Mac：

```sh
npm run mac:release
```

该命令在临时目录构建空白分享版，校验签名，用包内 Node 实际启动后台，检查仓库列表为空和安全退出，然后生成 `output/releases/v2.1.0/WorktreeDesk-2.1.0-macOS-arm64.zip`、安装说明和 SHA-256 文件。它不会替换根目录现有 App。上传方式见 [分享步骤](../docs/SHARING.md)。

检查源码：

```sh
npm run typecheck
npm run mac:analyze
npm run mac:test
npm run mac:test-native
npm run build
npm test
```

根目录 `npm test` 运行原有 Git 安全测试与 Flutter 后台集成测试。所有 Git 写入测试均使用独立临时仓库。

## 文件结构

- `lib/main.dart`：桌面主界面、仓库与布局管理。
- `lib/mind_map.dart`：脑图绘制、交互、磁吸和全景捕获。
- `lib/inspector.dart`：文件及差异浏览。
- `lib/dialogs.dart`：Git 操作表单、预览和明确确认。
- `lib/appearance.dart`、`lib/appearance_panel.dart`：外观数据与编辑。
- `lib/desk_api.dart`：本地服务生命周期及会话请求，将检测到的 Git 路径传给后台。
- `lib/git_setup.dart`：首次 Git 检测、安装引导、自动重检及进入主界面。
- `macos/Runner/GitSupport.swift`：无弹窗的真实 Git 探测和 Apple 安装请求；`mac:test-native` 用模拟状态测试，不会安装系统工具。
- `macos/Runner/`、`native/Host.swift`：AppKit 宿主、目录选择、PDF 保存和退出桥接。
- `../scripts/flutter-backend.mjs`：独立服务入口和首次设置导入。
- `../scripts/build-flutter-mac.mjs`：可重复的本机发布构建。

应用不推送远程、不强制删除、不自动 stash/rebase/reset，也不创建或绑定 Codex 任务。有关 Git 操作范围与保护条件，参见根目录 README。
