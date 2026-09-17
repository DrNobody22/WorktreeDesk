# Worktree Desk 2.0.0 · Mac 安装说明

适用：Apple 芯片 Mac（M 系列），macOS 13 或更新版本。

1. 解压 `WorktreeDesk-2.0.0-macOS-arm64.zip`。
2. 把里面的 **Worktree Desk Flutter.app** 拖到“应用程序”。
3. 双击打开。首次使用点击“添加仓库”，选择你自己的本地 Git 仓库。

应用已经包含 Flutter 和 Node 运行环境，不需要安装这些开发工具。操作 Git 仓库需要电脑已安装 Git；如果没有，可在“终端”运行 `xcode-select --install`，完成 Apple 命令行工具安装。

此版本采用本机签名，尚未取得 Apple Developer ID 签名和公证。如果 macOS 提示无法验证开发者，在确认下载来源可信后，按照 [Apple 官方说明](https://support.apple.com/zh-cn/102445)，到“系统设置 → 隐私与安全性”找到这次打开记录，选择“仍要打开”。不需要关闭系统安全保护。若提示包含恶意软件，请停止使用并核对下载来源。

分享版不包含作者的仓库列表、布局、日志或 Git 凭据。首次打开为空白，添加的仓库默认只读；需要修改 Git 时，在应用内启用管理并逐项预览、确认。

个人设置保存在 `~/Library/Application Support/Worktree Desk Flutter/`。更新时先按 ⌘Q 退出，再替换应用；已有设置会保留。关闭窗口也会安全退出本应用服务。

源码与更新：[WorktreeDesk 仓库](https://github.com/DrNobody22/WorktreeDesk)。这是私有仓库，访问者须先接受仓库所有者的邀请。

源码更新和 App 更新各自独立：GitHub Desktop 的 Pull 更新源码；使用已打包 App 时，需要从 Releases 下载新版本并替换旧 App。
