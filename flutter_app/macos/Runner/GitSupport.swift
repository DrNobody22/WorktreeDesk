import Darwin
import Foundation

struct GitCommandResult {
  let status: Int32?
  let output: String
  var timedOut = false
}

struct GitReadiness {
  let available: Bool
  var path: String? = nil
  var version: String? = nil
  let message: String

  var dictionary: [String: Any] {
    var result: [String: Any] = ["available": available, "message": message]
    if let path = path { result["path"] = path }
    if let version = version { result["version"] = version }
    return result
  }
}

struct GitInstallRequest {
  let requested: Bool
  let message: String
  var dictionary: [String: Any] { ["requested": requested, "message": message] }
}

/// All commands run on a worker queue. Dependencies are replaceable in native
/// tests so missing tools and installer replies never require changing this Mac.
final class GitSupport {
  struct Dependencies {
    var environment = ProcessInfo.processInfo.environment
    var isExecutable: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }
    var resolvePath: (String) -> String = { URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardized.path }
    var now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    var run: (String, [String], TimeInterval) -> GitCommandResult = GitSupport.runCommand
  }

  private let dependencies: Dependencies
  private let installLock = NSLock()
  private var requestingInstall = false

  init(dependencies: Dependencies = Dependencies()) { self.dependencies = dependencies }

  func check() -> GitReadiness {
    let deadline = dependencies.now() + 20
    var candidates = (dependencies.environment["PATH"] ?? "")
      .split(separator: ":", omittingEmptySubsequences: true)
      .filter { $0.hasPrefix("/") }
      .map { String($0) + "/git" }
    candidates += ["/opt/homebrew/bin/git", "/usr/local/bin/git"]

    // /usr/bin/git is an Apple launcher on a new Mac. Running it to detect Git
    // would itself show the installer, before the user has chosen to install.
    let selected = dependencies.run("/usr/bin/xcode-select", ["-p"], 2)
    if selected.status == 0 && !selected.timedOut {
      let directory = selected.output.trimmingCharacters(in: .whitespacesAndNewlines)
      if directory.hasPrefix("/") && !directory.contains("\n") {
        candidates.append(directory + "/usr/bin/git")
      }
    }
    // A valid CLT installation may coexist with a stale selected Xcode path.
    candidates.append("/Library/Developer/CommandLineTools/usr/bin/git")

    var visited = Set<String>()
    var foundOldVersion = false
    var foundBrokenExecutable = false
    for candidate in candidates {
      let remaining = deadline - dependencies.now()
      if remaining <= 0 { break }
      let path = dependencies.resolvePath(candidate)
      guard path.hasPrefix("/"), path != "/usr/bin/git",
            visited.insert(path).inserted, dependencies.isExecutable(path) else { continue }
      let result = dependencies.run(path, ["--version"], min(2, remaining))
      guard result.status == 0, !result.timedOut,
            let version = Self.parseVersion(result.output) else {
        foundBrokenExecutable = true
        continue
      }
      guard version.major > 2 || (version.major == 2 && version.minor >= 31) else {
        foundOldVersion = true
        continue
      }
      return GitReadiness(available: true, path: path, version: version.text, message: "Git 已就绪")
    }
    if foundOldVersion {
      return GitReadiness(available: false, message: "检测到的 Git 版本较旧，需要 Git 2.31 或更新版本。请更新 Apple 命令行工具或你安装的 Git，然后重新检测。")
    }
    if foundBrokenExecutable {
      return GitReadiness(available: false, message: "找到了 Git，但暂时无法运行。请重新检测；如果仍然失败，请安装或修复 Apple 命令行工具。")
    }
    return GitReadiness(available: false, message: "尚未检测到可用的 Git。可以安装 Apple 官方命令行工具，其中包含 Git。")
  }

  func requestInstallation() -> GitInstallRequest {
    installLock.lock()
    if requestingInstall {
      installLock.unlock()
      return GitInstallRequest(requested: false, message: "正在请求打开系统安装窗口，请稍候。")
    }
    requestingInstall = true
    installLock.unlock()
    defer {
      installLock.lock()
      requestingInstall = false
      installLock.unlock()
    }

    let result = dependencies.run("/usr/bin/xcode-select", ["--install"], 10)
    if result.status == 0 && !result.timedOut {
      // This only confirms that macOS accepted the request. Installation still
      // requires the user's system-dialog confirmation, download and license.
      return GitInstallRequest(requested: true, message: "已请求打开 Apple 安装窗口。请在系统窗口中完成安装；完成后会自动重新检测。")
    }
    if result.timedOut {
      return GitInstallRequest(requested: false, message: "暂时未收到系统安装程序的回应。如果安装窗口已经打开，请先在该窗口完成安装，再重新检测。")
    }
    if result.output.lowercased().contains("already installed") {
      return GitInstallRequest(requested: false, message: "macOS 提示命令行工具已经安装。请先重新检测；如仍不可用，请在“系统设置 → 通用 → 软件更新”中更新命令行工具。")
    }
    return GitInstallRequest(requested: false, message: "未能打开 Apple 安装窗口。请检查网络连接并重试，或在系统设置中检查命令行工具更新。")
  }

  private static func parseVersion(_ output: String) -> (major: Int, minor: Int, text: String)? {
    let line = String(output.split(whereSeparator: \.isNewline).first ?? "")
    guard let expression = try? NSRegularExpression(pattern: "^git version ([0-9]+)\\.([0-9]+)(?:\\.[0-9]+)?(?:\\s|$)"),
          let match = expression.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
          let majorRange = Range(match.range(at: 1), in: line),
          let minorRange = Range(match.range(at: 2), in: line),
          let major = Int(line[majorRange]), let minor = Int(line[minorRange]) else { return nil }
    return (major, minor, String(line.prefix(200)))
  }

  /// Nonblocking reads keep noisy or stuck executables from hanging a probe.
  /// The command receives no stdin, Git configuration, or interactive prompt.
  static func runCommand(_ executable: String, _ arguments: [String], _ timeout: TimeInterval) -> GitCommandResult {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    process.currentDirectoryURL = URL(fileURLWithPath: "/")
    var environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("GIT_") }
    environment["GIT_TERMINAL_PROMPT"] = "0"
    environment["GIT_CONFIG_NOSYSTEM"] = "1"
    environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
    environment["LC_ALL"] = "C"
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    let descriptor = pipe.fileHandleForReading.fileDescriptor
    let flags = fcntl(descriptor, F_GETFL)
    guard flags >= 0, fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) >= 0 else {
      return GitCommandResult(status: nil, output: "Cannot prepare command output")
    }
    defer {
      try? pipe.fileHandleForReading.close()
      try? pipe.fileHandleForWriting.close()
    }
    do { try process.run() }
    catch { return GitCommandResult(status: nil, output: error.localizedDescription) }
    try? pipe.fileHandleForWriting.close()

    var output = Data()
    var bytes = [UInt8](repeating: 0, count: 4096)
    func drain() {
      // Limit each pass even when a wrapper continuously writes output.
      for _ in 0..<16 {
        let count = Darwin.read(descriptor, &bytes, bytes.count)
        guard count > 0 else { break }
        if output.count < 16384 { output.append(contentsOf: bytes.prefix(min(count, 16384 - output.count))) }
      }
    }
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    while process.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
      drain()
      Thread.sleep(forTimeInterval: 0.02)
    }
    let timedOut = process.isRunning
    if timedOut {
      process.terminate()
      let grace = ProcessInfo.processInfo.systemUptime + 0.2
      while process.isRunning && ProcessInfo.processInfo.systemUptime < grace {
        drain()
        Thread.sleep(forTimeInterval: 0.02)
      }
      if process.isRunning { Darwin.kill(process.processIdentifier, SIGKILL) }
    }
    drain()
    return GitCommandResult(status: process.isRunning ? nil : process.terminationStatus,
      output: String(decoding: output, as: UTF8.self), timedOut: timedOut)
  }
}
