export const PROJECT_COLORS = [
  '#2E6E8E', '#A05A3C', '#5E7A4B', '#7A5A86', '#3F7D74',
  '#8A6A34', '#4F5F7A', '#8C4F58', '#4E6B57', '#6B5B95'
]

export function projectColor(id) {
  return PROJECT_COLORS[Math.abs(Number(id) || 0) % PROJECT_COLORS.length]
}
