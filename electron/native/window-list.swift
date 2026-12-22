// Prints on-screen standard windows as JSON (CG bounds, top-left origin, points).
// Ported from macshot's window snapping (CGWindowListCopyWindowInfo, layer 0 windows).
import CoreGraphics
import Foundation

let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    FileHandle.standardOutput.write(Data("[]".utf8))
    exit(0)
}

var windows: [[String: Any]] = []
for info in infoList {
    guard let layer = info[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
    let alpha = (info[kCGWindowAlpha as String] as? Double) ?? 1
    if alpha <= 0.01 { continue }
    guard let bounds = info[kCGWindowBounds as String] as? [String: Any] else { continue }
    let x = (bounds["X"] as? NSNumber)?.doubleValue ?? 0
    let y = (bounds["Y"] as? NSNumber)?.doubleValue ?? 0
    let width = (bounds["Width"] as? NSNumber)?.doubleValue ?? 0
    let height = (bounds["Height"] as? NSNumber)?.doubleValue ?? 0
    if width < 40 || height < 40 { continue }
    let owner = (info[kCGWindowOwnerName as String] as? String) ?? ""
    let name = (info[kCGWindowName as String] as? String) ?? ""
    let pid = (info[kCGWindowOwnerPID as String] as? Int) ?? 0
    let number = (info[kCGWindowNumber as String] as? Int) ?? 0
    windows.append([
        "windowId": number,
        "owner": owner,
        "name": name,
        "pid": pid,
        "x": x,
        "y": y,
        "width": width,
        "height": height,
    ])
}

let data = (try? JSONSerialization.data(withJSONObject: windows, options: [])) ?? Data("[]".utf8)
FileHandle.standardOutput.write(data)
