// Live Updates (Capgo, autoalojado) — Fase 1.
// La app NO descarga ni aplica nada por su cuenta al abrir: el
// código verifica en un punto controlado, después de que la pantalla
// principal ya cargó (ver App.tsx), y el paquete nuevo se activa al
// SIGUIENTE inicio, nunca a mitad de sesión ni de grabación GPS.
// - Sin servidor o sin internet: sin error visible, la app sigue
//   normal (todo va con try/catch y timeout corto).
// - notifyAppReady() se llama desde App.tsx cuando la pantalla
//   principal ya cargó (loading pasa a false): si un paquete nuevo
//   no confirma que cargó bien dentro de appReadyTimeout (30 s), el
//   plugin vuelve solo al paquete anterior en el siguiente inicio.
// - Solo corre en la app nativa (Android). En web (Vercel / PWA) el
//   plugin no hace nada y las actualizaciones las sigue llevando el
//   service worker de main.tsx.
import { CapacitorUpdater } from '@capgo/capacitor-updater'
import { isNative } from './native'

/** Servidor propio de paquetes (VPS, Fase 2). Nunca la nube de Capgo. */
export const LIVE_UPDATES_ENDPOINT = 'https://updates.mercaislamx.com'
/** Canal inicial: solo el teléfono de Luis. */
export const LIVE_UPDATES_CHANNEL = 'pruebas'
/** Primera versión web: la que trae el APK. El servidor la trata como base. */
export const LIVE_UPDATES_BASE_VERSION = '1.0.0'
/** La verificación no debe frenar la app: si el servidor no contesta rápido, se omite. */
const CHECK_TIMEOUT_MS = 8000

export type LiveUpdateSource = 'builtin' | 'ota' | 'web'

export interface LiveUpdateInfo {
  /** 'builtin' = versión del APK; 'ota' = paquete descargado; 'web' = navegador, sin plugin. */
  source: LiveUpdateSource
  version: string
  bundleId: string
  nativeVersion: string
}

export type LiveUpdateCheckStatus = 'up-to-date' | 'downloaded' | 'no-server' | 'not-native'

export interface LiveUpdateCheck {
  status: LiveUpdateCheckStatus
  version?: string
}

/** Versión web activa: del bundle OTA si hay uno, si no la del APK. Nunca rompe. */
export async function getLiveUpdateInfo(): Promise<LiveUpdateInfo> {
  if (!isNative()) {
    return { source: 'web', version: LIVE_UPDATES_BASE_VERSION, bundleId: 'builtin', nativeVersion: '' }
  }
  try {
    const { bundle, native } = await CapacitorUpdater.current()
    const isBuiltin = !bundle || bundle.id === 'builtin'
    return {
      source: isBuiltin ? 'builtin' : 'ota',
      version: bundle?.version || LIVE_UPDATES_BASE_VERSION,
      bundleId: bundle?.id || 'builtin',
      nativeVersion: native || '',
    }
  } catch {
    return { source: 'builtin', version: LIVE_UPDATES_BASE_VERSION, bundleId: 'builtin', nativeVersion: '' }
  }
}

/** Confirmar al plugin que el paquete web cargó bien. Temprano, sin
 *  bloquear el primer pintado; nunca falla (el plugin lo garantiza). */
export function notifyLiveUpdateReady(): void {
  if (!isNative()) return
  try {
    void CapacitorUpdater.notifyAppReady().catch(() => undefined)
  } catch {
    // Sin plugin nativo (web): no pasa nada.
  }
}

/** Preguntar al servidor si hay paquete web nuevo para este canal.
 *  Si lo hay: se descarga en segundo plano y queda para el siguiente
 *  inicio (next). Nunca recarga la app ni toca la sesión en curso.
 *  Sin conexión o con el servidor caído: 'no-server', en silencio. */
export async function checkForLiveUpdate(): Promise<LiveUpdateCheck> {
  if (!isNative()) return { status: 'not-native' }
  if (!navigator.onLine) return { status: 'no-server' }
  try {
    const current = await getLiveUpdateInfo()
    const url =
      `${LIVE_UPDATES_ENDPOINT}/api/updates` +
      `?channel=${encodeURIComponent(LIVE_UPDATES_CHANNEL)}` +
      `&version_name=${encodeURIComponent(current.version)}`
    const res = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!res.ok) return { status: 'no-server' }
    const data = (await res.json()) as {
      version?: unknown
      url?: unknown
      checksum?: unknown
      sessionKey?: unknown
    }
    const version = typeof data.version === 'string' ? data.version : ''
    const zipUrl = typeof data.url === 'string' ? data.url : ''
    // Sin versión nueva (o respuesta sin paquete): seguir con la actual.
    if (!version || !zipUrl || version === current.version) return { status: 'up-to-date' }
    const checksum = typeof data.checksum === 'string' ? data.checksum : undefined
    const sessionKey = typeof data.sessionKey === 'string' ? data.sessionKey : undefined
    const bundle = await CapacitorUpdater.download({ url: zipUrl, version, checksum, sessionKey })
    await CapacitorUpdater.next({ id: bundle.id })
    console.info(`[live-updates] Paquete ${version} descargado; se activa al siguiente inicio.`)
    return { status: 'downloaded', version }
  } catch (e) {
    console.warn('[live-updates] Verificación omitida (sin servidor o sin internet).', e)
    return { status: 'no-server' }
  }
}
