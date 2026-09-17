import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    configureFlutterContent()
    super.awakeFromNib()
  }

  func configureFlutterContent() {
    let controller = FlutterViewController()
    contentViewController = controller
    title = "Worktree Desk"
    minSize = NSSize(width: 1000, height: 650)
    setContentSize(NSSize(width: 1440, height: 900))
    backgroundColor = NSColor(calibratedRed: 0.96, green: 0.97, blue: 0.98, alpha: 1)
    isReleasedWhenClosed = false
    center()
    if let appDelegate = NSApp.delegate as? AppDelegate {
      delegate = appDelegate
      appDelegate.mainFlutterWindow = self
      appDelegate.connectNativeBridge(to: controller)
    }
    #if !WORKTREE_DESK_STANDALONE
    RegisterGeneratedPlugins(registry: controller)
    #endif
  }
}
