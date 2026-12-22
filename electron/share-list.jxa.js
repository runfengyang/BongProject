// JXA helper: list native macOS sharing services available for a set of paths.
// Invoked as: osascript -l JavaScript - '<json array of absolute paths>' (script via stdin)
ObjC.import('AppKit')
ObjC.import('Foundation')

function run(argv) {
  var paths = []
  try { paths = JSON.parse(argv[0] || '[]') } catch (error) { paths = [] }
  if (!Array.isArray(paths)) paths = [paths]
  paths = paths.filter(function (item) { return typeof item === 'string' && item.length > 0 })
  if (!paths.length) return '[]'

  var urls = $.NSMutableArray.alloc.init
  paths.forEach(function (item) { urls.addObject($.NSURL.fileURLWithPath(item)) })
  var items = $.NSArray.arrayWithArray(urls)
  var services = $.NSSharingService.sharingServicesForItems(items)
  var out = []
  for (var index = 0; index < services.count; index++) {
    var service = services.objectAtIndex(index)
    var can = false
    try { can = Boolean(service.canPerformWithItems(items)) } catch (error) { can = false }
    if (!can) continue
    var title = ''
    var name = ''
    try { title = ObjC.unwrap(service.title) } catch (error) { title = '' }
    try { name = ObjC.unwrap(service.name) } catch (error) { name = '' }
    if (!title || !name) continue
    out.push({ title: String(title), name: String(name) })
  }
  return JSON.stringify(out)
}
