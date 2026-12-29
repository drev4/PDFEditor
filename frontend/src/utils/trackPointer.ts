/**
 * Follows one mouse, pen or finger from the press that started a gesture until
 * it ends.
 *
 * One, because a second finger on the screen reports its own movements and would
 * make the element jump between the two. On `document`, so the gesture goes on
 * outside the element and ends wherever it is let go. `pointercancel` ends it
 * too: it is what arrives instead of `pointerup` when the browser takes over.
 */
export function trackPointer(
  start: MouseEvent,
  onMove: (event: PointerEvent) => void,
  onEnd: () => void
): () => void {
  const id = (start as PointerEvent).pointerId
  const move = (event: PointerEvent) => {
    if (event.pointerId === id) onMove(event)
  }
  const end = (event: PointerEvent) => {
    if (event.pointerId !== id) return
    stop()
    onEnd()
  }
  const stop = () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', end)
    document.removeEventListener('pointercancel', end)
  }

  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', end)
  document.addEventListener('pointercancel', end)
  return stop
}
