// JXA helper: perform one native macOS sharing service (e.g. AirDrop / Messages / Notes) for paths.
// Invoked as: osascript -l JavaScript - '<json array of absolute paths>' '<service name>' (script via stdin)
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
  var serviceName = String(argv[1] || '')
  if (!paths.length || !serviceName) return 'invalid'

  var service = $.NSSharingService.sharingServiceNamed(serviceName)
  if (isNilObject(service)) return 'missing'

  var urls = $.NSMutableArray.alloc.init
  paths.forEach(function (item) { urls.addObject($.NSURL.fileURLWithPath(item)) })
  var items = $.NSArray.arrayWithArray(urls)

  var state = { done: false }
  ObjC.registerSubclass({
    name: 'BPShareSendDelegate',
    superclass: 'NSObject',
    protocols: ['NSSharingServiceDelegate'],
    methods: {
      'sharingService:didShareItems:': {
        types: ['void', ['id', 'id']],
        implementation: function () { state.done = true }
      },
      'sharingService:didFailWithError:': {
        types: ['void', ['id', 'id']],
        implementation: function () { state.done = true }
      }
    }
  })
  var delegate = $.BPShareSendDelegate.alloc.init
  try { service.setDelegate(delegate) } catch (error) {}

  var app = $.NSApplication.sharedApplication
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
  try { service.performWithItems(items) } catch (error) { return 'error:' + error }
  app.activateIgnoringOtherApps(true)

  var deadline = Date.now() + 600000
  while (!state.done && Date.now() < deadline) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2))
  }
  return 'done'
}
