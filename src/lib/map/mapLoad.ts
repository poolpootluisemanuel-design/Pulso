// Carga del mapa PULSO (bug mapa frío 1.0.39).
//
// El mapa arrancaba en frío: TileJSON en serie antes de poder pedir
// tiles, sprite/glifos/tiles compitiendo y un watchdog que recargaba
// descartando el progreso (peor caso ~48 s de fondo punteado). Aquí
// vive lo que lo arregla sin tocar GPS/rutas/música:
// - Watchdog progresivo: con avance se extiende hasta ~25 s totales.
// - Plantilla fechada de tiles guardada en localStorage: el estilo
//   la inyecta como tiles:[...] y pide tiles desde el primer
//   instante, sin esperar el TileJSON. Se refresca en segundo plano
//   y se invalida si envejece o los tiles responden 404/410.
// - Precarga idle al abrir la app: TileJSON + sprite + glifos y la
//   rejilla z14 3×3 de la zona conocida, para poblar la caché HTTP.
// - Telemetría mínima local (solo Administración, solo pruebas):
//   marcas de carga sin ubicación precisa ni secretos.
//
// Módulo sin MapLibre: la lógica pura la prueba
// scripts/test-pulso-map-style.mjs en Node.
import {
  isValidTileTemplate,
  OPENFREEMAP_GLYPHS_URL,
  OPENFREEMAP_SPRITE_URL,
  OPENFREEMAP_TILEJSON_URL,
} from './pulsoMapStyle.ts'

export { isValidTileTemplate }

/** Primera revisión del watchdog: 12 s sin primer tile real. */
export const STYLE_LOAD_TIMEOUT_MS = 12000

/** Techo total del incidente vectorial: con avance se espera hasta
 *  aquí antes de satélite; sin avance se reintenta dentro de este
 *  presupuesto. Peor caso a satélite ~25 s, no ~48 s. */
export const STYLE_LOAD_MAX_MS = 25000

/** Reintentos automáticos del vector ante error TileJSON/fuente,
 *  acotados por STYLE_LOAD_MAX_MS. Sprite/glifos no son fatales. */
export const VECTOR_RETRY_DELAYS_MS = [1500, 4000, 9000] as const

export type WatchdogAction = 'extend' | 'retry' | 'satellite'

/** Decisión del watchdog al vencer la revisión de 12 s (o la
 *  extensión): con avance no se descarta el progreso, se extiende
 *  hasta el techo; sin avance se recarga si quedan reintentos y
 *  tiempo; si no, satélite. */
export function watchdogAction(opts: {
  elapsedMs: number
  progress: boolean
  retriesLeft: number
}): WatchdogAction {
  if (opts.elapsedMs >= STYLE_LOAD_MAX_MS) return 'satellite'
  if (opts.progress) return 'extend'
  if (opts.retriesLeft > 0) return 'retry'
  return 'satellite'
}

/** Un reintento por error solo cabe si su espera no pasa el techo. */
export function retryFitsDeadline(elapsedMs: number, delayMs: number): boolean {
  return elapsedMs + delayMs < STYLE_LOAD_MAX_MS
}

// --- Plantilla fechada de tiles -------------------------------------

export const TILE_TEMPLATE_KEY = 'pulso_map_tile_template'
/** La plantilla rota semanalmente en OpenFreeMap; con más de 7 días
 *  no se inyecta (se vuelve al TileJSON) y la precarga la renueva. */
export const TILE_TEMPLATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Lee lo guardado ({template, savedAt}) y devuelve la plantilla
 *  solo si es válida y no envejeció. Pura para la prueba de Node. */
export function parseStoredTileTemplate(raw: string | null, now: number): string | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as { template?: unknown; savedAt?: unknown }
    if (!isValidTileTemplate(data.template)) return null
    if (typeof data.savedAt !== 'number' || now - data.savedAt > TILE_TEMPLATE_MAX_AGE_MS) return null
    return data.template
  } catch {
    return null
  }
}

export function getStoredTileTemplate(): string | null {
  try {
    return parseStoredTileTemplate(localStorage.getItem(TILE_TEMPLATE_KEY), Date.now())
  } catch {
    return null
  }
}

export function saveTileTemplate(template: string): void {
  if (!isValidTileTemplate(template)) return
  try {
    localStorage.setItem(TILE_TEMPLATE_KEY, JSON.stringify({ template, savedAt: Date.now() }))
  } catch { /* sin localStorage: se sigue con TileJSON */ }
}

export function invalidateTileTemplate(): void {
  try {
    localStorage.removeItem(TILE_TEMPLATE_KEY)
  } catch { /* noop */ }
}

// --- Telemetría mínima (solo pruebas, Administración) ---------------

export const MAP_DIAG_KEY = 'pulso_map_diag_v1'
export const MAP_DIAG_MAX = 40

export interface MapDiagEvent {
  /** Epoch ms. */
  t: number
  kind: string
  /** ms desde el inicio del intento, cuando aplica. */
  ms?: number
  status?: number
  attempt?: number
  note?: string
}

/** Anillo local acotado. Nunca recibe ubicación precisa ni secretos:
 *  solo tipo de marca, tiempos, status y notas cortas del código. */
export function recordMapDiag(kind: string, extra: Omit<MapDiagEvent, 't' | 'kind'> = {}): void {
  try {
    const events = getMapDiag()
    const event: MapDiagEvent = { t: Date.now(), kind }
    if (extra.ms !== undefined) event.ms = Math.round(extra.ms)
    if (extra.status !== undefined) event.status = extra.status
    if (extra.attempt !== undefined) event.attempt = extra.attempt
    if (extra.note) event.note = extra.note.slice(0, 80)
    events.push(event)
    localStorage.setItem(MAP_DIAG_KEY, JSON.stringify(events.slice(-MAP_DIAG_MAX)))
  } catch { /* telemetría nunca rompe el mapa */ }
}

export function getMapDiag(): MapDiagEvent[] {
  try {
    const raw = localStorage.getItem(MAP_DIAG_KEY)
    if (!raw) return []
    const data = JSON.parse(raw) as unknown
    if (!Array.isArray(data)) return []
    return data.filter(
      (e): e is MapDiagEvent =>
        !!e && typeof e === 'object' &&
        typeof (e as MapDiagEvent).t === 'number' &&
        typeof (e as MapDiagEvent).kind === 'string',
    ).slice(-MAP_DIAG_MAX)
  } catch {
    return []
  }
}

// --- Rejilla de calentamiento z14 -----------------------------------

export interface MapCenter { lat: number; lng: number }

/** Tile XYZ que contiene el punto (Web Mercator). */
export function tileXY(lat: number, lng: number, z: number): { x: number; y: number } {
  const n = 2 ** z
  const clampedLat = Math.max(-85.05113, Math.min(85.05113, lat))
  const x = Math.floor(((lng + 180) / 360) * n)
  const latRad = (clampedLat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  }
}

/** URLs de la rejilla 3×3 en z14 alrededor del centro: a z15/z16 el
 *  mapa sobrezooma desde estos tiles (maxzoom de la fuente = 14),
 *  así que calentarlos pobla la caché HTTP de la zona que se verá. */
export function warmupTileUrls(template: string, center: MapCenter, z = 14): string[] {
  if (!isValidTileTemplate(template)) return []
  const { x, y } = tileXY(center.lat, center.lng, z)
  const n = 2 ** z
  const urls = new Set<string>()
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      const tx = Math.max(0, Math.min(n - 1, x + dx))
      const ty = Math.max(0, Math.min(n - 1, y + dy))
      urls.add(
        template
          .replace('{z}', String(z))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty)),
      )
    }
  }
  return [...urls]
}

// --- Precarga idle ----------------------------------------------------

const GLYPH_FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'] as const
/** Grabación GPS en curso ya guardada por la app: su último punto es
 *  la última posición conocida sin pedir ubicación nueva. Solo se
 *  lee; no se guarda ninguna ubicación precisa nueva. */
const GPS_SAVED_KEY = 'pulso_local_gps_in_progress'

function lastKnownCenter(hint: MapCenter): MapCenter {
  try {
    const raw = localStorage.getItem(GPS_SAVED_KEY)
    if (raw) {
      const data = JSON.parse(raw) as { points?: Array<{ lat?: unknown; lng?: unknown }> }
      const last = data.points?.[data.points.length - 1]
      if (last && typeof last.lat === 'number' && typeof last.lng === 'number') {
        return { lat: last.lat, lng: last.lng }
      }
    }
  } catch { /* sin grabación guardada: centro de zona */ }
  return hint
}

let warmupScheduled = false

/** Precarga en idle, una vez por sesión: TileJSON (renueva la
 *  plantilla guardada), sprite y glifos que el estilo pedirá, y la
 *  rejilla z14 de la zona. No compite con el arranque ni con una
 *  grabación: si falla, el mapa sigue como hoy. */
export function scheduleMapWarmup(zoneCenterHint: MapCenter): void {
  if (warmupScheduled || typeof window === 'undefined') return
  warmupScheduled = true
  const run = () => { void runMapWarmup(zoneCenterHint) }
  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
  }).requestIdleCallback
  if (ric) ric(run, { timeout: 4000 })
  else window.setTimeout(run, 2500)
}

async function runMapWarmup(zoneCenterHint: MapCenter): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  const startedAt = performance.now()
  let template = getStoredTileTemplate()
  try {
    const res = await fetch(OPENFREEMAP_TILEJSON_URL)
    if (res.ok) {
      const data = (await res.json()) as { tiles?: unknown }
      const fresh = Array.isArray(data.tiles) ? data.tiles[0] : null
      if (isValidTileTemplate(fresh)) {
        saveTileTemplate(fresh)
        template = fresh
      }
    }
  } catch { /* sin red o TileJSON caído: queda la plantilla guardada */ }

  const retina = typeof window !== 'undefined' && window.devicePixelRatio > 1
  const spriteBase = OPENFREEMAP_SPRITE_URL + (retina ? '@2x' : '')
  const urls = [
    `${spriteBase}.json`,
    `${spriteBase}.png`,
    ...GLYPH_FONTS.map((font) =>
      OPENFREEMAP_GLYPHS_URL
        .replace('{fontstack}', encodeURIComponent(font))
        .replace('{range}', '0-255'),
    ),
    ...(template ? warmupTileUrls(template, lastKnownCenter(zoneCenterHint)) : []),
  ]
  const results = await Promise.allSettled(urls.map((url) => fetch(url)))
  const ok = results.filter((r) => r.status === 'fulfilled' && r.value.ok).length
  recordMapDiag(ok > 0 ? 'precarga-ok' : 'precarga-fallo', {
    ms: performance.now() - startedAt,
    note: `${ok}/${urls.length} recursos`,
  })
}
