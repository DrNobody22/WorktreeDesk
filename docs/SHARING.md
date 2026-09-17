# 用 GitHub Desktop 分享源码和 Mac App

源码放在仓库，编译好的 App 放在同一仓库的 Releases。不要把 `.app`、`runtime/`、`.tooling/`、个人设置或构建目录加入 Git。

## 仓库所有者

1. 打开 GitHub Desktop，选择 **WorktreeDesk**，确认分支是 `main`。
2. 检查 Changes，填写版本说明，点击 **Commit to main**，再点击 **Push origin**。
3. 在 GitHub 仓库网页打开 **Settings → Collaborators → Add people**，邀请朋友的 GitHub 用户名。仓库保持私有即可。
4. 在项目目录运行 `npm run mac:release`，生成 `output/releases/v2.0.0/WorktreeDesk-2.0.0-macOS-arm64.zip`、安装说明和 SHA-256 校验文件。此命令始终生成空白分享版，不导入个人设置，也不会替换你正在使用的根目录 App。
5. 打开仓库的 **Releases → Draft a new release**，创建标签 `v2.0.0`，目标选择刚推送的提交，填写标题与版本说明，附加 App ZIP、安装说明和校验文件，然后发布。GitHub 会自动提供这个标签对应的源码 ZIP。
6. 把仓库链接和 Release 链接发给朋友。

后续版本应提高版本号，并使用新的标签。构建要求和环境安装见 [Flutter 构建说明](../flutter_app/README.md)。

## 接收方

先登录自己的 GitHub 账号并接受邀请。

- **源码**：GitHub Desktop → **File → Clone Repository → URL**，填入 `https://github.com/DrNobody22/WorktreeDesk.git`。选好保存目录后点击 Clone。下次更新点击 **Fetch origin → Pull origin**；如有自己的未提交改动，先提交或妥善保存。
- **直接运行**：打开仓库 Releases，下载 `WorktreeDesk-2.0.0-macOS-arm64.zip`，按包内安装说明使用。下载 `Source code (zip)` 只会得到源码，不会得到已编译 App。

GitHub Desktop 同步源码，不会自动更新已安装的 App。新 App 版本需要另外下载替换。朋友仅运行 App 时，不需要安装 GitHub Desktop、Flutter 或 Node。

参考：[GitHub Desktop 推送更改](https://docs.github.com/en/desktop/adding-and-cloning-repositories/adding-an-existing-project-to-github-using-github-desktop)、[GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。
