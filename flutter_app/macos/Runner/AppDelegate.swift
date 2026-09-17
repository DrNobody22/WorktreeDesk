import Cocoa
import CoreText
import FlutterMacOS
import UniformTypeIdentifiers

#if !WORKTREE_DESK_STANDALONE
@main
#endif
class AppDelegate: FlutterAppDelegate, NSWindowDelegate {
  private var nativeChannel: FlutterMethodChannel?
  private var waitingForQuit = false
  private let gitSupport = GitSupport()

  func connectNativeBridge(to controller: FlutterViewController) {
    let channel = FlutterMethodChannel(name: "worktree_desk/native", binaryMessenger: controller.engine.binaryMessenger)
    nativeChannel = channel
    channel.setMethodCallHandler { [weak self] call, result in
      guard let self = self else { return result(FlutterError(code: "closed", message: "应用正在退出", details: nil)) }
      switch call.method {
      case "checkGit":
        DispatchQueue.global(qos: .userInitiated).async {
          let readiness = self.gitSupport.check()
          DispatchQueue.main.async { result(readiness.dictionary) }
        }
      case "installGit":
        DispatchQueue.global(qos: .userInitiated).async {
          let installation = self.gitSupport.requestInstallation()
          DispatchQueue.main.async { result(installation.dictionary) }
        }
      case "getPaths":
        let resources = Bundle.main.resourceURL!.appendingPathComponent("backend", isDirectory: true)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        result([
          "resourceRoot": resources.path,
          "dataDir": support.appendingPathComponent("Worktree Desk Flutter", isDirectory: true).path,
        ])
      case "pickDirectory":
        let panel = NSOpenPanel()
        panel.title = "选择 Git 仓库文件夹"
        panel.prompt = "选择仓库"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        if let window = self.mainFlutterWindow {
          panel.beginSheetModal(for: window) { response in
            result(response == .OK ? panel.url?.path : nil)
          }
        } else {
          result(panel.runModal() == .OK ? panel.url?.path : nil)
        }
      case "exportPdf":
        self.exportPdf(call.arguments, result: result)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  private func exportPdf(_ arguments: Any?, result: @escaping FlutterResult) {
    guard let values = arguments as? [String: Any],
          let bytes = values["png"] as? FlutterStandardTypedData,
          bytes.data.count <= 100 * 1024 * 1024,
          let image = NSImage(data: bytes.data),
          let bitmap = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
          bitmap.width > 0, bitmap.height > 0 else {
      result(FlutterError(code: "invalid_image", message: "无法读取画布图像", details: nil))
      return
    }
    let panel = NSSavePanel()
    panel.title = "导出工作树画布"
    panel.prompt = "导出 PDF"
    panel.allowedContentTypes = [.pdf]
    panel.canCreateDirectories = true
    let suggested = (values["suggestedName"] as? String ?? "Worktree Desk.pdf")
      .replacingOccurrences(of: "/", with: "-")
      .replacingOccurrences(of: ":", with: "-")
    panel.nameFieldStringValue = suggested.hasSuffix(".pdf") ? suggested : "\(suggested).pdf"
    let finish: (NSApplication.ModalResponse) -> Void = { response in
      guard response == .OK, let destination = panel.url else { result(nil); return }
      do {
        // Generate in memory first; an encoding error cannot truncate an
        // existing file. NSSavePanel owns overwrite consent.
        let data = try Self.makePDF(bitmap: bitmap, metadata: values)
        try data.write(to: destination, options: .atomic)
        result(destination.path)
      } catch {
        result(FlutterError(code: "export_failed", message: "PDF 保存失败：\(error.localizedDescription)", details: nil))
      }
    }
    if let window = mainFlutterWindow { panel.beginSheetModal(for: window, completionHandler: finish) }
    else { finish(panel.runModal()) }
  }

  static func makePDF(bitmap: CGImage, metadata: [String: Any]) throws -> Data {
    func string(_ name: String, fallback: String = "", limit: Int = 4096) -> String {
      String((metadata[name] as? String ?? fallback).prefix(limit))
    }
    func timestamp(_ value: String) -> String {
      let iso = ISO8601DateFormatter()
      iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      var date = iso.date(from: value)
      if date == nil { iso.formatOptions = [.withInternetDateTime]; date = iso.date(from: value) }
      guard let parsed = date else { return value }
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "zh_Hans_CN")
      formatter.timeZone = .current
      formatter.dateFormat = "yyyy-MM-dd HH:mm:ss zzz"
      return formatter.string(from: parsed)
    }
    func attributed(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor) -> NSAttributedString {
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineBreakMode = .byCharWrapping
      paragraph.lineSpacing = 5
      return NSAttributedString(string: text, attributes: [
        .font: NSFont.systemFont(ofSize: size, weight: weight),
        .foregroundColor: color,
        .paragraphStyle: paragraph,
      ])
    }
    func height(_ text: NSAttributedString, width: CGFloat) -> CGFloat {
      let frame = CTFramesetterCreateWithAttributedString(text)
      let size = CTFramesetterSuggestFrameSizeWithConstraints(frame, CFRange(location: 0, length: 0), nil,
        CGSize(width: width, height: .greatestFiniteMagnitude), nil)
      return ceil(size.height) + 2
    }
    func draw(_ text: NSAttributedString, in rectangle: CGRect, context: CGContext) {
      context.saveGState()
      context.textMatrix = .identity
      let framesetter = CTFramesetterCreateWithAttributedString(text)
      let frame = CTFramesetterCreateFrame(framesetter, CFRange(location: 0, length: 0), CGPath(rect: rectangle, transform: nil), nil)
      CTFrameDraw(frame, context)
      context.restoreGState()
    }

    let title = string("title", fallback: "Worktree Desk · 工作树全景", limit: 600)
    var lines: [String] = []
    let repoPath = string("repoPath")
    if !repoPath.isEmpty { lines.append("仓库：\(repoPath)") }
    lines.append("基准分支：\(string("base", fallback: "未设置", limit: 300))")
    let updated = string("updatedAt", limit: 100)
    if !updated.isEmpty { lines.append("状态更新：\(timestamp(updated))") }
    let exported = string("exportedAt", fallback: ISO8601DateFormatter().string(from: Date()), limit: 100)
    lines.append("导出时间：\(timestamp(exported))")
    let titleText = attributed(title, size: 25, weight: .semibold,
      color: NSColor(calibratedRed: 0.18, green: 0.28, blue: 0.22, alpha: 1))
    let detailText = attributed(lines.joined(separator: "\n"), size: 13, weight: .regular,
      color: NSColor(calibratedRed: 0.35, green: 0.4, blue: 0.36, alpha: 1))

    let maximum: CGFloat = 14400
    let margin: CGFloat = 36
    // Use a legible document width while embedding every pixel of the complete
    // canvas image; exceptionally tall canvases scale within PDF page limits.
    let pageWidth = min(1800, max(840, CGFloat(bitmap.width) + margin * 2))
    let contentWidth = pageWidth - margin * 2
    let titleHeight = height(titleText, width: contentWidth)
    let detailHeight = height(detailText, width: contentWidth)
    let headerHeight = titleHeight + 12 + detailHeight + 28
    let availableHeight = max(1, maximum - margin * 2 - headerHeight)
    let scale = min(contentWidth / CGFloat(bitmap.width), availableHeight / CGFloat(bitmap.height))
    let imageSize = CGSize(width: CGFloat(bitmap.width) * scale, height: CGFloat(bitmap.height) * scale)
    var page = CGRect(x: 0, y: 0, width: pageWidth, height: margin * 2 + headerHeight + imageSize.height)

    let data = NSMutableData()
    guard let consumer = CGDataConsumer(data: data as CFMutableData),
          let context = CGContext(consumer: consumer, mediaBox: &page, [
            kCGPDFContextTitle as String: title,
            kCGPDFContextCreator as String: "Worktree Desk",
          ] as CFDictionary) else {
      throw NSError(domain: "WorktreeDeskPDF", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法创建 PDF 画布"])
    }
    context.beginPDFPage(nil)
    context.setFillColor(NSColor.white.cgColor)
    context.fill(page)
    let titleBottom = page.height - margin - titleHeight
    draw(titleText, in: CGRect(x: margin, y: titleBottom, width: contentWidth, height: titleHeight), context: context)
    let detailBottom = titleBottom - 12 - detailHeight
    draw(detailText, in: CGRect(x: margin, y: detailBottom, width: contentWidth, height: detailHeight), context: context)
    context.setStrokeColor(NSColor(calibratedRed: 0.85, green: 0.89, blue: 0.84, alpha: 1).cgColor)
    context.setLineWidth(1)
    context.move(to: CGPoint(x: margin, y: detailBottom - 12))
    context.addLine(to: CGPoint(x: page.width - margin, y: detailBottom - 12))
    context.strokePath()
    context.draw(bitmap, in: CGRect(x: (pageWidth - imageSize.width) / 2, y: margin, width: imageSize.width, height: imageSize.height))
    context.endPDFPage()
    context.closePDF()
    return data as Data
  }

  override func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if waitingForQuit { return .terminateLater }
    guard let channel = nativeChannel else { return .terminateNow }
    waitingForQuit = true
    channel.invokeMethod("quitRequested", arguments: nil) { [weak self] response in
      DispatchQueue.main.async {
        guard let self = self else { return }
        self.waitingForQuit = false
        let safeToQuit = (response as? Bool) == true
        sender.reply(toApplicationShouldTerminate: safeToQuit)
      }
    }
    // Let Dart await the authenticated backend quit response. If Git is busy,
    // Dart returns false and leaves the window open without terminating it.
    return .terminateLater
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    NSApp.terminate(self)
    return false
  }

  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
}
