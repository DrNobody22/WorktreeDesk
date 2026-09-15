import Cocoa

final class WorktreeDeskDelegate: NSObject, NSApplicationDelegate {
    private var busy = false
    private var checkingStatus = false
    private var controlWindow: NSWindow?
    private var statusField: NSTextField?
    private var openButton: NSButton?
    private var quitButton: NSButton?
    private var statusTimer: Timer?
    private var authorizedToolURL: URL?
    private var authorizingToolAccess = false
    private var mayRefreshStatus = false
    private var toolRoot: String {
        Bundle.main.object(forInfoDictionaryKey: "WorktreeDeskRoot") as? String
            ?? Bundle.main.bundleURL.deletingLastPathComponent().path
    }
    private var logPath: String { toolRoot + "/.worktree-desk/server.log" }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        let parent = NSMenuItem()
        parent.submenu = appMenu
        menu.addItem(parent)
        let open = NSMenuItem(title: "打开脑图页面", action: #selector(openDesk), keyEquivalent: "o")
        open.target = self
        appMenu.addItem(open)
        let log = NSMenuItem(title: "查看日志位置", action: #selector(revealLog), keyEquivalent: "l")
        log.target = self
        appMenu.addItem(log)
        let authorize = NSMenuItem(title: "授权工具目录…", action: #selector(authorizeToolDirectory), keyEquivalent: "")
        authorize.target = self
        appMenu.addItem(authorize)
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(NSMenuItem(title: "退出 Worktree Desk", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        NSApp.mainMenu = menu
        showControlWindow()
        statusTimer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in self?.refreshStatus() }
        openDesk()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showControlWindow()
        openDesk()
        return true
    }

    private func showControlWindow() {
        if let window = controlWindow {
            window.makeKeyAndOrderFront(nil)
            return
        }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 258),
            styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Worktree Desk"
        window.isReleasedWhenClosed = false
        window.center()
        guard let content = window.contentView else { return }
        let title = NSTextField(labelWithString: "Worktree Desk")
        title.font = .systemFont(ofSize: 24, weight: .semibold)
        title.frame = NSRect(x: 28, y: 192, width: 360, height: 32)
        content.addSubview(title)
        let subtitle = NSTextField(labelWithString: "在脑图中查看和管理本机 Git 工作树")
        subtitle.font = .systemFont(ofSize: 13)
        subtitle.textColor = .secondaryLabelColor
        subtitle.frame = NSRect(x: 28, y: 163, width: 365, height: 20)
        content.addSubview(subtitle)
        let status = NSTextField(labelWithString: "启动中…")
        status.font = .systemFont(ofSize: 14, weight: .medium)
        status.setAccessibilityIdentifier("worktree-desk-status")
        status.frame = NSRect(x: 28, y: 124, width: 365, height: 23)
        content.addSubview(status)
        statusField = status

        let open = NSButton(title: "打开脑图页面", target: self, action: #selector(openDesk))
        open.bezelStyle = .rounded
        open.frame = NSRect(x: 22, y: 75, width: 147, height: 34)
        open.keyEquivalent = "\r"
        content.addSubview(open)
        openButton = open
        let log = NSButton(title: "查看日志", target: self, action: #selector(revealLog))
        log.bezelStyle = .rounded
        log.frame = NSRect(x: 171, y: 75, width: 107, height: 34)
        content.addSubview(log)
        let quit = NSButton(title: "安全退出", target: NSApp, action: #selector(NSApplication.terminate(_:)))
        quit.bezelStyle = .rounded
        quit.frame = NSRect(x: 280, y: 75, width: 117, height: 34)
        content.addSubview(quit)
        quitButton = quit
        let authorize = NSButton(title: "授权工具目录…", target: self, action: #selector(authorizeToolDirectory))
        authorize.bezelStyle = .rounded
        authorize.frame = NSRect(x: 22, y: 38, width: 147, height: 32)
        content.addSubview(authorize)
        let note = NSTextField(labelWithString: "关闭窗口或浏览器标签页不会退出本地服务。")
        note.font = .systemFont(ofSize: 11)
        note.textColor = .secondaryLabelColor
        note.frame = NSRect(x: 28, y: 9, width: 365, height: 24)
        content.addSubview(note)
        controlWindow = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func setStatus(_ text: String, working: Bool) {
        statusField?.stringValue = text
        openButton?.isEnabled = !working
        quitButton?.isEnabled = !working
    }

    private func refreshStatus() {
        guard mayRefreshStatus && !busy && !checkingStatus else { return }
        checkingStatus = true
        runLauncher("status") { success, detail in
            self.checkingStatus = false
            guard !self.busy else { return }
            self.setStatus(success ? (detail.contains("未运行") ? "服务已停止，可重新打开脑图" : "正在运行 · 仅本机可访问") : "暂时无法读取运行状态", working: false)
        }
    }

    @objc private func authorizeToolDirectory() {
        guard !authorizingToolAccess else { return }
        authorizingToolAccess = true
        let panel = NSOpenPanel()
        panel.title = "授权 Worktree Desk 工具目录"
        panel.message = "请选择 WorktreeDesk 文件夹，允许本程序读取自己的启动文件和运行环境。此操作不会启用任何 Git 仓库的管理权限。"
        panel.prompt = "授权此工具目录"
        panel.directoryURL = URL(fileURLWithPath: toolRoot, isDirectory: true)
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = false
        panel.allowsMultipleSelection = false
        NSApp.activate(ignoringOtherApps: true)
        let response = panel.runModal()
        authorizingToolAccess = false
        guard response == .OK, let selected = panel.url else { return }
        let expected = URL(fileURLWithPath: toolRoot, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
        guard selected.standardizedFileURL.resolvingSymlinksInPath() == expected else {
            showError("请选择本工具目录", "只接受：" + toolRoot)
            return
        }
        authorizedToolURL?.stopAccessingSecurityScopedResource()
        _ = selected.startAccessingSecurityScopedResource()
        authorizedToolURL = selected
        do {
            // Read only the two known program files after the normal system folder selection.
            _ = try Data(contentsOf: selected.appendingPathComponent("scripts/launcher.mjs"))
            let runtime = try FileHandle(forReadingFrom: selected.appendingPathComponent("runtime/node"))
            _ = try runtime.read(upToCount: 32)
            try runtime.close()
            if !busy { openDesk() }
        } catch {
            showError("工具目录仍不可读取", error.localizedDescription)
        }
    }

    private func runLauncher(_ command: String, completion: @escaping (Bool, String) -> Void) {
        let root = toolRoot
        DispatchQueue.global(qos: .userInitiated).async {
            if command == "quit" {
                let dataRoot = ProcessInfo.processInfo.environment["WORKTREE_DESK_DATA_DIR"] ?? root + "/.worktree-desk"
                do { _ = try FileManager.default.attributesOfItem(atPath: dataRoot + "/instance.json") }
                catch {
                    let cocoa = error as NSError
                    if cocoa.domain == NSCocoaErrorDomain && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(cocoa.code) {
                        DispatchQueue.main.async { completion(true, "本地服务未运行，已退出控制窗口。") }
                        return
                    }
                    DispatchQueue.main.async { completion(false, "无法核对本地服务记录，请先授权工具目录：" + error.localizedDescription) }
                    return
                }
            }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: root + "/runtime/node")
            process.arguments = [root + "/scripts/launcher.mjs", command]
            process.currentDirectoryURL = URL(fileURLWithPath: root)
            let output = Pipe()
            process.standardOutput = output
            process.standardError = output
            let completionLock = NSLock()
            var completed = false
            func finish(_ success: Bool, _ detail: String) {
                completionLock.lock()
                if completed { completionLock.unlock(); return }
                completed = true
                completionLock.unlock()
                DispatchQueue.main.async { completion(success, detail) }
            }
            do {
                try process.run()
                // The parent must not keep a writer open while waiting for the child's EOF.
                output.fileHandleForWriting.closeFile()
                let timeout = command == "status" ? 8.0 : (command == "quit" ? 20.0 : 55.0)
                let watchdog = DispatchWorkItem {
                    if process.isRunning {
                        // This Process is our direct launcher child; detached services are untouched.
                        process.terminate()
                        finish(false, "等待本地启动器超时。请检查 macOS 文件访问提示及日志，再重试。已请求结束本次启动助手，没有强制停止本地服务或其他程序。")
                    }
                }
                DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout, execute: watchdog)
                let data = output.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                watchdog.cancel()
                let message = String(data: data, encoding: .utf8) ?? "请查看本程序日志。"
                let success = process.terminationStatus == 0
                finish(success, message)
            } catch {
                finish(false, "无法运行本地启动器：" + error.localizedDescription)
            }
        }
    }

    private func showError(_ heading: String, _ detail: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = heading
        alert.informativeText = detail + "\n\n日志位置：" + logPath
        alert.addButton(withTitle: "好")
        if heading == "Worktree Desk 启动失败" { alert.addButton(withTitle: "授权工具目录…") }
        let response = alert.runModal()
        if response == .alertSecondButtonReturn { authorizeToolDirectory() }
    }

    @objc private func openDesk() {
        guard !busy else { return }
        busy = true
        setStatus("启动中…", working: true)
        runLauncher("start") { success, detail in
            self.busy = false
            self.mayRefreshStatus = success
            self.setStatus(success ? "正在运行 · 仅本机可访问" : "启动失败，请查看日志", working: false)
            if !success { self.showError("Worktree Desk 启动失败", detail) }
        }
    }

    @objc private func revealLog() {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: logPath)])
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !busy else {
            showError("请稍候再退出", "本程序正在启动或处理退出请求。")
            return .terminateCancel
        }
        busy = true
        setStatus("退出中…", working: true)
        runLauncher("quit") { success, detail in
            self.busy = false
            self.setStatus(success ? "已安全退出" : "退出未完成，请重试", working: false)
            if !success { self.showError("Worktree Desk 尚未退出", detail) }
            NSApp.reply(toApplicationShouldTerminate: success)
        }
        return .terminateLater
    }
}

let application = NSApplication.shared
let delegate = WorktreeDeskDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
