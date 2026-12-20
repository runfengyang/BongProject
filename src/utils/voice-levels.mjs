export function createLevelHistory(capacity = 144) {
  const levels = new Array(capacity).fill(0)
  let filled = 0
  return {
    levels,
    get filled() {
      return filled
    },
    push(level) {
      const value = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0
      levels.copyWithin(0, 1)
      levels[capacity - 1] = value
      if (filled < capacity) filled += 1
    },
    reset() {
      levels.fill(0)
      filled = 0
    }
  }
}
