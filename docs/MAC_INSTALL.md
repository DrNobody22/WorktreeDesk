# Worktree Desk 2.1.0 · Mac 安装说明

适用：Apple 芯片 Mac（M 系列），macOS 13 或更新版本。

1. 解压 `WorktreeDesk-2.1.0-macOS-arm64.zip`。
2. 把里面的 **Worktree Desk Flutter.app** 拖到“应用程序”。
3. 双击打开。应用会先检测 Git：已安装时直接进入工作空间；未安装时，点击“安装 Git”，在 Apple 系统窗口中确认安装并等待完成。应用每 5 秒自动重新检测，成功后自动继续。
4. 首次使用点击“添加本地仓库”，选择你自己的本地 Git 仓库。

应用已经包含 Flutter、Node 运行环境和本地服务，不需要另行安装这些开发工具，也不需要手动启动服务。Git 需要 2.31 或更新版本；应用会检查真实的 Git 程序，不会把系统占位程序误认为已安装。

Git 安装使用 Apple 官方命令行工具安装流程，首次下载需要联网，并需要你在系统窗口中确认；应用不会代替你确认系统安装协议。安装取消或失败后可以再次点击“安装 Git”，也可以在自行安装后点击“重新检测”。自动检测最多持续 30 分钟，之后可手动重新检测；关闭应用不会取消系统已开始的安装。若系统提示工具已安装但 Git 仍不可用，请在“系统设置 → 通用 → 软件更新”中检查更新。详情见 [Apple 命令行工具安装说明](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools)。

此版本采用本机签名，尚未取得 Apple Developer ID 签名和公证。如果 macOS 提示无法验证开发者，在确认下载来源可信后，按照 [Apple 官方说明](https://support.apple.com/zh-cn/102445)，到“系统设置 → 隐私与安全性”找到这次打开记录，选择“仍要打开”。不需要关闭系统安全保护。若提示包含恶意软件，请停止使用并核对下载来源。

分享版不包含作者的仓库列表、布局、日志或 Git 凭据。首次打开为空白，添加的仓库默认只读；需要修改 Git 时，在应用内启用管理并逐项预览、确认。

个人设置保存在 `~/Library/Application Support/Worktree Desk Flutter/`。更新时先按 ⌘Q 退出，再替换应用；已有设置会保留。关闭窗口也会安全退出本应用服务。

源码与更新：[WorktreeDesk 仓库](https://github.com/DrNobody22/WorktreeDesk)。这是私有仓库，访问者须先接受仓库所有者的邀请。

源码更新和 App 更新各自独立：GitHub Desktop 的 Pull 更新源码；使用已打包 App 时，需要从 Releases 下载新版本并替换旧 App。
