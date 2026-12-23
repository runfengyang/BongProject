// 平台能力开关：Electron 桌面版没有 window.__BP_CAPS__，所有能力默认开启。
// HarmonyOS 的 harmony-preload.js 会注入 __BP_CAPS__ 关闭尚未移植的入口。
export function capability(name) {
  const caps = typeof window !== 'undefined' ? window.__BP_CAPS__ : null
  if (!caps || typeof caps !== 'object') return true
  return caps[name] !== false
}

export function capabilityFlag(name) {
  return Boolean(capability(name))
}
