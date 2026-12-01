// Abrir un enlace externo desde PULSO (p. ej. la descarga del APK
// nuevo en UpdatePrompt).
// - En la app NATIVA de Android se usa el plugin oficial
//   @capacitor/browser (Chrome Custom Tab): ANTES se usaba
//   window.open(url, '_blank'), pero la WebView de Capacitor no
//   implementa onCreateWindow ni ventanas múltiples, así que ese
//   window.open se ignoraba en silencio y el enlace no abría nada.
//   Con Browser.open el enlace sí se abre en el navegador del sistema.
// - En web, window.open sí funciona: abre una pestaña nueva.
import { Browser } from '@capacitor/browser'
import { isNative } from './native'

/** Abre una URL externa (navegador del sistema). */
export async function openExternalUrl(url: string): Promise<void> {
  if (isNative()) {
    try {
      await Browser.open({ url })
      return
    } catch {
      // Si el plugin falla, se intenta con window.open como respaldo.
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}
