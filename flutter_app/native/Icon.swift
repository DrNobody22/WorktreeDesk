import AppKit
import Foundation

// Generates all standard macOS icon representations from native vector shapes.
// Usage: xcrun swift Icon.swift /absolute/path/WorktreeDesk.icns
func color(_ hex: UInt32, alpha: CGFloat = 1) -> NSColor {
  NSColor(calibratedRed: CGFloat((hex >> 16) & 255) / 255,
          green: CGFloat((hex >> 8) & 255) / 255,
          blue: CGFloat(hex & 255) / 255, alpha: alpha)
}

func circle(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat, fill: NSColor, outline: NSColor? = nil, lineWidth: CGFloat = 0) {
  let path = NSBezierPath(ovalIn: NSRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
  fill.setFill()
  path.fill()
  if let outline = outline { outline.setStroke(); path.lineWidth = lineWidth; path.stroke() }
}

func render(_ pixels: Int) throws -> Data {
  guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let graphics = NSGraphicsContext(bitmapImageRep: bitmap) else {
    throw NSError(domain: "WorktreeDeskIcon", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法创建图标画布"])
  }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = graphics
  defer { NSGraphicsContext.restoreGraphicsState() }
  graphics.cgContext.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
  graphics.imageInterpolation = .high
  graphics.cgContext.setShouldAntialias(true)

  let frame = NSRect(x: 72, y: 72, width: 880, height: 880)
  let tile = NSBezierPath(roundedRect: frame, xRadius: 195, yRadius: 195)
  NSGraphicsContext.saveGraphicsState()
  let shadow = NSShadow()
  shadow.shadowColor = color(0x233B2D, alpha: 0.2)
  shadow.shadowBlurRadius = 23
  shadow.shadowOffset = NSSize(width: 0, height: -13)
  shadow.set()
  color(0xF5F5E9).setFill()
  tile.fill()
  NSGraphicsContext.restoreGraphicsState()
  NSGradient(starting: color(0xECEFDF), ending: color(0xFFFFF6))!.draw(in: tile, angle: 75)

  // A subtle inset catches light along the squircle without relying on an asset.
  let inner = NSBezierPath(roundedRect: frame.insetBy(dx: 2, dy: 2), xRadius: 193, yRadius: 193)
  color(0xFFFFFF, alpha: 0.82).setStroke()
  inner.lineWidth = 3
  inner.stroke()

  let ink = color(0x426B57)
  let branch = NSBezierPath()
  branch.move(to: NSPoint(x: 335, y: 512))
  branch.line(to: NSPoint(x: 450, y: 512))
  branch.curve(to: NSPoint(x: 550, y: 672), controlPoint1: NSPoint(x: 524, y: 512), controlPoint2: NSPoint(x: 469, y: 672))
  branch.line(to: NSPoint(x: 672, y: 672))
  branch.move(to: NSPoint(x: 450, y: 512))
  branch.curve(to: NSPoint(x: 550, y: 352), controlPoint1: NSPoint(x: 524, y: 512), controlPoint2: NSPoint(x: 469, y: 352))
  branch.line(to: NSPoint(x: 672, y: 352))
  ink.setStroke()
  branch.lineWidth = 34
  branch.lineCapStyle = .round
  branch.lineJoinStyle = .round
  branch.stroke()

  NSGraphicsContext.saveGraphicsState()
  let nodeShadow = NSShadow()
  nodeShadow.shadowColor = color(0x233B2D, alpha: 0.16)
  nodeShadow.shadowBlurRadius = 12
  nodeShadow.shadowOffset = NSSize(width: 0, height: -7)
  nodeShadow.set()
  circle(316, 512, 112, fill: ink)
  circle(685, 672, 91, fill: color(0xACC198))
  circle(685, 352, 91, fill: color(0xDCC4A1))
  NSGraphicsContext.restoreGraphicsState()

  // The root is a workspace; the two inset points read clearly at Dock sizes.
  let workspace = NSBezierPath(roundedRect: NSRect(x: 265, y: 472, width: 102, height: 80), xRadius: 16, yRadius: 16)
  color(0xFFFFF4).setStroke()
  workspace.lineWidth = 13
  workspace.stroke()
  let header = NSBezierPath()
  header.move(to: NSPoint(x: 270, y: 526))
  header.line(to: NSPoint(x: 362, y: 526))
  header.lineWidth = 11
  header.lineCapStyle = .round
  header.stroke()
  circle(685, 672, 31, fill: color(0xF8FAEF))
  circle(685, 352, 31, fill: color(0xFFFAEE))

  guard let png = bitmap.representation(using: .png, properties: [:]) else {
    throw NSError(domain: "WorktreeDeskIcon", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法编码图标"])
  }
  return png
}

guard CommandLine.arguments.count == 2 else {
  fputs("Usage: xcrun swift Icon.swift /absolute/path/WorktreeDesk.icns\n", stderr)
  exit(2)
}
let output = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
do {
  // Modern ICNS files are a big-endian container of individually tagged PNG
  // images. Encode the container directly without a separate conversion tool.
  func encodedLength(_ value: Int) -> Data {
    var length = UInt32(value).bigEndian
    return withUnsafeBytes(of: &length) { Data($0) }
  }
  let representations: [(String, Int)] = [
    ("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128),
    ("ic08", 256), ("ic09", 512), ("ic10", 1024),
    ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512),
  ]
  var elements = Data()
  for (tag, size) in representations {
    let png = try render(size)
    elements.append(Data(tag.utf8))
    elements.append(encodedLength(png.count + 8))
    elements.append(png)
  }
  var icon = Data("icns".utf8)
  icon.append(encodedLength(elements.count + 8))
  icon.append(elements)
  try icon.write(to: output, options: .atomic)
  print(output.path)
} catch {
  fputs("图标生成失败：\(error.localizedDescription)\n", stderr)
  exit(1)
}
