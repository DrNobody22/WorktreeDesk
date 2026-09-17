import Foundation

private final class Fixture {
  var paths: [String] = ["/usr/bin", "/bin"]
  var executables: Set<String> = ["/usr/bin/git"]
  var resolved: [String: String] = [:]
  var replies: [String: GitCommandResult] = [:]
  var calls: [(String, [String])] = []
  var elapsed: TimeInterval = 0
  var commandDuration: TimeInterval = 0

  func support() -> GitSupport {
    var dependencies = GitSupport.Dependencies()
    dependencies.environment = ["PATH": paths.joined(separator: ":")]
    dependencies.isExecutable = { self.executables.contains($0) }
    dependencies.resolvePath = { self.resolved[$0] ?? $0 }
    dependencies.now = { self.elapsed }
    dependencies.run = { path, args, _ in
      self.calls.append((path, args))
      self.elapsed += self.commandDuration
      return self.replies[path + " " + args.joined(separator: " ")] ?? GitCommandResult(status: 1, output: "missing")
    }
    return GitSupport(dependencies: dependencies)
  }

  func git(_ path: String, version: String = "2.39.5 (Apple Git-154)") {
    executables.insert(path)
    replies[path + " --version"] = GitCommandResult(status: 0, output: "git version \(version)\n")
  }
}

@main
struct GitSupportTests {
  static func main() throws {
    var count = 0
    func test(_ name: String, _ body: () throws -> Void) rethrows {
      try body()
      count += 1
      print("PASS \(name)")
    }

    test("fresh Mac never executes the system Git stub or opens installer") {
      let fixture = Fixture()
      let result = fixture.support().check()
      precondition(!result.available)
      precondition(fixture.calls.count == 1)
      precondition(fixture.calls[0].0 == "/usr/bin/xcode-select" && fixture.calls[0].1 == ["-p"])
    }
    test("symlinks to the system stub and relative PATH entries are skipped") {
      let fixture = Fixture()
      fixture.paths = ["", ".", "relative", "/custom/bin", "/usr/bin"]
      fixture.resolved["/custom/bin/git"] = "/usr/bin/git"
      precondition(!fixture.support().check().available)
      precondition(fixture.calls.count == 1)
    }
    test("CLT executable is verified and returned instead of the Apple stub") {
      let fixture = Fixture()
      let path = "/Library/Developer/CommandLineTools/usr/bin/git"
      fixture.replies["/usr/bin/xcode-select -p"] = GitCommandResult(status: 0, output: "/Library/Developer/CommandLineTools\n")
      fixture.git(path)
      let result = fixture.support().check()
      precondition(result.available && result.path == path && result.version == "git version 2.39.5 (Apple Git-154)")
      precondition(!fixture.calls.contains { $0.0 == "/usr/bin/git" })
    }
    test("selected Xcode location with spaces works without a shell") {
      let fixture = Fixture()
      let directory = "/Applications/Xcode Next.app/Contents/Developer"
      fixture.replies["/usr/bin/xcode-select -p"] = GitCommandResult(status: 0, output: directory + "\n")
      fixture.git(directory + "/usr/bin/git", version: "2.31.0")
      precondition(fixture.support().check().path == directory + "/usr/bin/git")
    }
    test("custom absolute PATH Git is preferred and its canonical path returned") {
      let fixture = Fixture()
      fixture.paths = ["/custom/bin", "/usr/bin"]
      fixture.resolved["/custom/bin/git"] = "/custom/git/2.50/bin/git"
      fixture.git("/custom/git/2.50/bin/git", version: "2.50.1")
      precondition(fixture.support().check().path == "/custom/git/2.50/bin/git")
    }
    test("Homebrew Git is found even when absent from Finder PATH") {
      let fixture = Fixture()
      fixture.git("/opt/homebrew/bin/git", version: "2.51.0")
      precondition(fixture.support().check().path == "/opt/homebrew/bin/git")
    }
    test("old Git is rejected with the required version") {
      let fixture = Fixture()
      fixture.git("/opt/homebrew/bin/git", version: "2.30.9")
      let result = fixture.support().check()
      precondition(!result.available && result.message.contains("2.31"))
    }
    test("old or broken candidates do not hide usable CLT Git") {
      let fixture = Fixture()
      fixture.git("/opt/homebrew/bin/git", version: "2.30.0")
      fixture.executables.insert("/usr/local/bin/git")
      fixture.git("/Library/Developer/CommandLineTools/usr/bin/git")
      precondition(fixture.support().check().path == "/Library/Developer/CommandLineTools/usr/bin/git")
    }
    test("unrecognized or failed output never counts as an installed Git") {
      for reply in [GitCommandResult(status: 0, output: "something 2.50.0"),
                    GitCommandResult(status: 1, output: "git version 2.50.0"),
                    GitCommandResult(status: 0, output: "git version 2.50.0", timedOut: true)] {
        let fixture = Fixture()
        fixture.executables.insert("/opt/homebrew/bin/git")
        fixture.replies["/opt/homebrew/bin/git --version"] = reply
        precondition(!fixture.support().check().available)
      }
    }
    test("repeated canonical paths are probed once") {
      let fixture = Fixture()
      fixture.paths = ["/opt/homebrew/bin", "/opt/homebrew/bin"]
      fixture.executables.insert("/opt/homebrew/bin/git")
      precondition(!fixture.support().check().available)
      precondition(fixture.calls.filter { $0.0 == "/opt/homebrew/bin/git" }.count == 1)
    }
    test("total probe budget stops a long PATH with failing executables") {
      let fixture = Fixture()
      fixture.paths = (0..<40).map { "/tool\($0)" }
      fixture.executables.formUnion(fixture.paths.map { $0 + "/git" })
      fixture.commandDuration = 2
      precondition(!fixture.support().check().available)
      precondition(fixture.calls.count <= 10)
    }
    test("successful installer request is not installation completion") {
      let fixture = Fixture()
      fixture.replies["/usr/bin/xcode-select --install"] = GitCommandResult(status: 0, output: "install requested")
      let support = fixture.support()
      let result = support.requestInstallation()
      precondition(result.requested && result.message.contains("系统窗口"))
      precondition(fixture.calls.count == 1 && fixture.calls[0].1 == ["--install"])
      precondition(!support.check().available)
    }
    test("installer already-installed reply asks for recheck and updates") {
      let fixture = Fixture()
      fixture.replies["/usr/bin/xcode-select --install"] = GitCommandResult(status: 1, output: "command line tools are already installed")
      let result = fixture.support().requestInstallation()
      precondition(!result.requested && result.message.contains("软件更新"))
    }
    test("installer timeout and error never report a successful request") {
      for reply in [GitCommandResult(status: nil, output: "", timedOut: true), GitCommandResult(status: 1, output: "failed")] {
        let fixture = Fixture()
        fixture.replies["/usr/bin/xcode-select --install"] = reply
        precondition(!fixture.support().requestInstallation().requested)
      }
    }
    test("real runner preserves literal arguments and captures output") {
      let result = GitSupport.runCommand("/usr/bin/printf", ["%s", "literal; $(not a shell)"], 2)
      precondition(result.status == 0 && result.output == "literal; $(not a shell)" && !result.timedOut)
    }
    test("real runner bounds a stuck child process") {
      let started = ProcessInfo.processInfo.systemUptime
      let result = GitSupport.runCommand("/bin/sleep", ["5"], 0.08)
      precondition(result.timedOut && ProcessInfo.processInfo.systemUptime - started < 1.5)
    }
    test("real runner drains noisy output with a memory cap") {
      let result = GitSupport.runCommand("/usr/bin/yes", ["bounded output"], 0.08)
      precondition(result.timedOut && result.output.utf8.count <= 16384 && !result.output.isEmpty)
    }
    print("\(count) native Git setup tests passed; no installer was launched.")
    if CommandLine.arguments.contains("--probe") {
      let result = GitSupport().check()
      print("This Mac: \(result.available ? "ready" : "unavailable") · \(result.path ?? result.message)")
    }
  }
}
