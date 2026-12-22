// JXA helper: show the native macOS share sheet (AirDrop, Messages, Notes, …) for a list of paths.
// Invoked by main.js as: osascript -l JavaScript - '<json array of absolute paths>' (script via stdin)
ObjC.import('AppKit')
ObjC.import('Foundation')

function isNilObject(value) {
  if (!value) return true
  var text = String(value)
  return text === '[id nil]' || text === '[objc nil]'
}

function run(argv) {
  var paths = []
  try { paths = JSON.parse(argv[0] || '[]') } catch (error) { paths = [] }
  if (!Array.isArray(paths)) paths = [paths]
  paths = paths.filter(function (item) { return typeof item === 'string' && item.length > 0 })
  if (!paths.length) return 'no-paths'

  var app = $.NSApplication.sharedApplication
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)

  var items = $.NSMutableArray.alloc.init
  paths.forEach(function (item) { items.addObject($.NSURL.fileURLWithPath(item)) })

  var state = { done: false, service: null }

  ObjC.registerSubclass({
    name: 'BPSharePickerDelegate',
    superclass: 'NSObject',
    protocols: ['NSSharingServicePickerDelegate', 'NSSharingServiceDelegate'],
    methods: {
      'sharingServicePicker:didChooseSharingService:': {
        types: ['void', ['id', 'id']],
        implementation: function (picker, service) {
          if (isNilObject(service)) {
            state.done = true
            return
          }
          state.service = service
          try { service.setDelegate(delegate) } catch (error) {}
          service.performWithItems(items)
        }
      },
      'sharingService:didShareItems:': {
        types: ['void', ['id', 'id']],
        implementation: function () {
          state.done = true
        }
      },
      'sharingService:didFailWithError:': {
        types: ['void', ['id', 'id']],
        implementation: function () {
          state.done = true
        }
      }
    }
  })

  var delegate = $.BPSharePickerDelegate.alloc.init
  var picker = $.NSSharingServicePicker.alloc.initWithItems(items)
  picker.setDelegate(delegate)

  var mouse = $.NSEvent.mouseLocation
  var anchor = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(mouse.x - 16, mouse.y - 56, 32, 16), $.NSWindowStyleMaskBorderless, $.NSBackingStoreBuffered, false)
  anchor.setOpaque(false)
  anchor.setBackgroundColor($.NSColor.clearColor)
  anchor.setLevel($.NSFloatingWindowLevel)
  anchor.setIgnoresMouseEvents(true)
  anchor.orderFrontRegardless

  picker.showRelativeToRectOfViewPreferredEdge($.NSMakeRect(0, 0, 32, 16), anchor.contentView, $.NSRectEdgeMaxX)
  app.activateIgnoringOtherApps(true)

  var pickerDeadline = Date.now() + 120000
  while (!state.done && Date.now() < pickerDeadline) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
  }

  if (!isNilObject(state.service)) {
    var shareDeadline = Date.now() + 600000
    while (!state.done && Date.now() < shareDeadline) {
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2))
    }
  }
  return isNilObject(state.service) ? 'dismissed' : 'shared'
}
