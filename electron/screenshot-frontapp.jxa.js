// JXA helper for the screenshot overlay: report the frontmost app before a capture
// (so it can be restored afterwards) and reactivate an app by pid.
// Invoked as: osascript -l JavaScript - '<json>' (script via stdin)
ObjC.import('AppKit')
ObjC.import('Foundation')

function isNilObject(value) {
  if (!value) return true
  const text = String(value)
  return text === '[id nil]' || text === '[objc nil]'
}

function run(argv) {
  let input = {}
  try { input = JSON.parse(argv[0] || '{}') } catch (error) { input = {} }
  if (input && input.action === 'activate') {
    const pid = Number(input.pid || 0)
    if (!pid) return 'no-pid'
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
    if (isNilObject(app)) return 'missing'
    // NSApplicationActivateIgnoringOtherApps = 2
    const ok = app.activateWithOptions(2)
    return ok ? 'ok' : 'failed'
  }
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication
  if (isNilObject(front)) return '{}'
  let bundleId = ''
  let name = ''
  try { bundleId = ObjC.unwrap(front.bundleIdentifier) || '' } catch (error) { bundleId = '' }
  try { name = ObjC.unwrap(front.localizedName) || '' } catch (error) { name = '' }
  return JSON.stringify({ pid: Number(front.processIdentifier), bundleId: String(bundleId), name: String(name) })
}
