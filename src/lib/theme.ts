/* Etapa 0 rediseño real: tema global único claro/oscuro.
   Inicial: elección guardada (migra la vieja de Entrenar) o,
   si nunca eligió, prefers-color-scheme del sistema. */
import { Capacitor, SystemBars, SystemBarsStyle, SystemBarType } from '@capacitor/core'

export function initialDarkTheme(): boolean {
  try {
    const saved = localStorage.getItem('pulso_theme') ?? localStorage.getItem('pulso_entrenar_theme')
    if (saved) return saved === 'dark'
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  } catch { return false }
}

/** Barras del sistema según el tema DE LA APP, no del sistema:
 *  estado y navegación con iconos oscuros sobre marfil / claros
 *  sobre ciruela. En web solo theme-color (PWA). */
export function applyThemeChrome(dark: boolean): void {
  try {
    document.documentElement.dataset.theme = dark ? 'pulso-dark' : 'pulso'
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1E141D' : '#FFF9F0')
    if (Capacitor.isNativePlatform()) {
      void SystemBars.setStyle({
        style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
        bar: SystemBarType.StatusBar,
      }).catch(() => undefined)
      void SystemBars.setStyle({
        style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
        bar: SystemBarType.NavigationBar,
      }).catch(() => undefined)
    }
  } catch { /* noop */ }
}
