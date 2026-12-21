// Keep this state on the captured gesture, not on the panel that disappears.
// Reversing 8 CSS pixels restores the panel even after dragging far past the edge.
export function sidebarGesture(edge:number, initiallyOpen=true) {
  let bottom = initiallyOpen ? null : edge
  let foldAt = edge
  return (x:number) => {
    if (bottom !== null) {
      bottom = Math.min(bottom,x)
      if (x-bottom < 8) return false
      foldAt = Math.min(edge,bottom+2)
      bottom = null
    } else if (x<=foldAt) {
      bottom = x
      return false
    } else {
      foldAt = x > edge ? edge : Math.max(foldAt,x-8)
    }
    return true
  }
}
