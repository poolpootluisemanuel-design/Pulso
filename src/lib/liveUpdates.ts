// Live Updates (Capgo, autoalojado) — Fase 1.
// La app NO descarga ni aplica nada por su cuenta al abrir: el
// código verifica en un punto controlado, después de que la pantalla
// principal ya cargó (ver App.tsx), y el paquete nuevo se activa al
// SIGUIENTE inicio, nunca a mitad de sesión ni de grabación GPS.
// - Sin servidor o sin internet: sin error visible, la app sigue
//   normal (todo va con try/catch y timeout corto).
// - notifyAppReady() se llama desde App.tsx APENAS React monta,
//   ANTES de cargar datos: significa «el paquete montó», no «los
//   datos llegaron». Si se esperara a que termine la carga de datos,
//   una conexión lenta haría que el plugin tomara el paquete por roto
//   (30 s) y el botón de restaurar se saboteara solo.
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
export const LIVE_UPDATES_BASE_VERSION = '1.0.30'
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
  /** Texto del error cuando la verificación falló (para diagnóstico visible). */
  error?: string
  at?: string
}

/** Última verificación, guardada para que Administración la pueda mostrar. */
const LAST_CHECK_KEY = 'pulso-live-update-last-check'

export function getLastLiveUpdateCheck(): LiveUpdateCheck | null {
  try {
    const raw = localStorage.getItem(LAST_CHECK_KEY)
    return raw ? (JSON.parse(raw) as LiveUpdateCheck) : null
  } catch {
    return null
  }
}

function saveLastLiveUpdateCheck(check: LiveUpdateCheck): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, JSON.stringify(check))
  } catch {
    // Sin almacenamiento: el diagnóstico solo no se guarda.
  }
}

/** Paquetes que el plugin tiene guardados en el teléfono, con su estado. */
export interface LiveUpdateBundle {
  version: string
  status: string
}

export async function listLiveUpdateBundles(): Promise<LiveUpdateBundle[]> {
  if (!isNative()) return []
  try {
    const { bundles } = await CapacitorUpdater.list()
    return (bundles || []).map((b) => ({ version: b.version, status: b.status }))
  } catch {
    return []
  }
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
 *  bloquear el primer pintado; nunca falla (el plugin lo garantiza).
 *  Además marca la app como lista para la pantalla honesta de
 *  index.html: si el paquete no montara nada en 10 s, esa pantalla
 *  ofrece volver a la versión anterior. */
export function notifyLiveUpdateReady(): void {
  try {
    const w = window as unknown as { __PULSO_READY__?: boolean; __PULSO_MARK_READY__?: () => void }
    w.__PULSO_READY__ = true
    w.__PULSO_MARK_READY__?.()
  } catch {
    // Sin ventana (no pasa en la app): no pasa nada.
  }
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
      `${LIVE_UPDATES_ENDPOINT}/api/updates.php` +
      `?channel=${encodeURIComponent(LIVE_UPDATES_CHANNEL)}` +
      `&version_name=${encodeURIComponent(current.version)}`
    const res = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!res.ok) {
      const check: LiveUpdateCheck = { status: 'no-server', error: `HTTP ${res.status}`, at: new Date().toISOString() }
      saveLastLiveUpdateCheck(check)
      return check
    }
    const data = (await res.json()) as {
      version?: unknown
      url?: unknown
      checksum?: unknown
      sessionKey?: unknown
      session_key?: unknown
    }
    const version = typeof data.version === 'string' ? data.version : ''
    const zipUrl = typeof data.url === 'string' ? data.url : ''
    // Sin versión nueva (o respuesta sin paquete): seguir con la actual.
    if (!version || !zipUrl || version === current.version) {
      const check: LiveUpdateCheck = { status: 'up-to-date', version: current.version, at: new Date().toISOString() }
      saveLastLiveUpdateCheck(check)
      return check
    }
    const checksum = typeof data.checksum === 'string' ? data.checksum : undefined
    // El servidor manda la llave de sesión como "sessionKey" (camelCase,
    // como la API de Capgo) y también como "session_key" (spec local):
    // aceptar las dos. Sin ella el plugin rechaza la descarga antes de
    // pedir el zip ("Session key required when public key is present").
    const sessionKeyRaw = data.sessionKey ?? data.session_key
    const sessionKey = typeof sessionKeyRaw === 'string' ? sessionKeyRaw : undefined
    const bundle = await CapacitorUpdater.download({ url: zipUrl, version, checksum, sessionKey })
    await CapacitorUpdater.next({ id: bundle.id })
    console.info(`[live-updates] Paquete ${version} descargado; se activa al siguiente inicio.`)
    const check: LiveUpdateCheck = { status: 'downloaded', version, at: new Date().toISOString() }
    saveLastLiveUpdateCheck(check)
    return check
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.warn('[live-updates] Verificación omitida (sin servidor o sin internet).', e)
    const check: LiveUpdateCheck = { status: 'no-server', error: message, at: new Date().toISOString() }
    saveLastLiveUpdateCheck(check)
    return check
  }
}
