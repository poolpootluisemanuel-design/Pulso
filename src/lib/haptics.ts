/* Etapa 6: háptica ligera sin plugin nuevo (no hay
   @capacitor/haptics instalado): navigator.vibrate en WebView.
   Respeta prefers-reduced-motion y se limita sola para no
   vibrar en exceso; si el teléfono no vibra, no pasa nada. */
let last = 0
export function haptic(ms: 10 | 18 = 10): void {
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const now = Date.now()
    if (now - last < 120) return
    last = now
    navigator.vibrate?.(ms)
  } catch { /* sin vibración: no pasa nada */ }
}
