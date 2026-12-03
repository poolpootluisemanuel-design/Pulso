// Publicar un recorrido GPS sin migración de base de datos.
//
// La tabla `posts` solo tiene id/profile_id/author_name/text/created_at
// y RLS de workouts solo deja leer los entrenamientos propios, así que
// un post NO puede referenciar el workout por id esperando que los
// demás lean la ruta. La tarjeta del post es autocontenida: el texto
// lleva una primera línea con un marcador que la UI oculta al
// renderizar:
//
//   [recorrido:<workoutId>|<deporte>|<distanciaKm>|<duracionMin>|<pasos>|<polilinea>]
//   <texto del usuario (opcional)>
//
// La polilínea es la ruta codificada (algoritmo de Google, 5 decimales)
// reducida a 40 puntos. El texto total se limita a 950 caracteres
// (el límite de la base es 1000). Un post viejo o con el marcador roto
// se renderiza como texto normal: el parseo es tolerante.
//
// Limpieza post-lanzamiento: columna workout_id en posts + política RLS
// «recorridos publicados visibles» para leer la ruta completa del
// workout en vez de la polilínea reducida.
import type { Post, Workout } from './types'
import { haversineKm } from './utils'

const ROUTE_MARKER_PREFIX = '[recorrido:'
const MAX_POST_CHARS = 950
const MAX_ROUTE_POINTS = 40

/** Metros que se recortan del inicio y del fin del trazo al
 *  compartir (auditor N1): el punto exacto de salida/llegada puede
 *  ser la casa del usuario. */
export const SHARE_TRIM_METERS = 100

/** Texto honesto de las modales de compartir (auditor N1, desviación
 *  deliberada del texto de la maqueta decidida por el coordinador:
 *  el post sí muestra el nombre visible y la fecha/hora). Por flujo
 *  (diseñador N1 + auditor N2): la modal de ruta dibujada no menciona
 *  pasos (ahí nunca hay pasos) y la de fin de grabación no menciona
 *  el nombre (ahí no se pide nombre). Ambas comparten la base. */
const SHARE_PRIVACY_BASE =
  'Se comparte el trazo (sin los primeros y últimos 100 m; si la ruta es muy corta, no se comparte trazo), la distancia, el deporte, la duración'

/** Ruta dibujada (RoutesTab): incluye el nombre que le puso el usuario. */
export const SHARE_PRIVACY_TEXT_DRAWN =
  `${SHARE_PRIVACY_BASE} y el nombre que le pusiste. La publicación muestra tu nombre visible y la fecha y hora.`

/** Fin de grabación (PublishWorkoutCard): incluye los pasos. */
export const SHARE_PRIVACY_TEXT_RECORDED =
  `${SHARE_PRIVACY_BASE} y los pasos. La publicación muestra tu nombre visible y la fecha y hora.`

type LatLng = { lat: number; lng: number }

interface ParsedRoutePost {
  workoutId: string
  sport: string
  distanceKm?: number
  durationMin: number
  steps?: number
  /** Ruta reducida (para el mapa del feed). La ruta completa solo la ve el dueño. */
  route: LatLng[]
  /** Texto del usuario (sin el marcador). */
  note: string
}

// --- Polilínea de Google (5 decimales), sin dependencias ---

const PRECISION = 1e5

function encodeSigned(n: number): string {
  let v = n < 0 ? ~(n << 1) : n << 1
  let out = ''
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v & 0x1f)) + 63)
    v >>= 5
  }
  return out + String.fromCharCode(v + 63)
}

function encodePolyline(route: LatLng[]): string {
  let lastLat = 0
  let lastLng = 0
  let out = ''
  for (const p of route) {
    const lat = Math.round(p.lat * PRECISION)
    const lng = Math.round(p.lng * PRECISION)
    out += encodeSigned(lat - lastLat) + encodeSigned(lng - lastLng)
    lastLat = lat
    lastLng = lng
  }
  return out
}

function decodePolyline(str: string): LatLng[] | null {
  try {
    const out: LatLng[] = []
    let i = 0
    let lat = 0
    let lng = 0
    while (i < str.length) {
      let shift = 0
      let result = 0
      let b = 0
      do {
        if (i >= str.length) return null
        b = str.charCodeAt(i++) - 63
        if (Number.isNaN(b) || b < 0) return null
        result |= (b & 0x1f) << shift
        shift += 5
      } while (b >= 0x20)
      const dlat = result & 1 ? ~(result >> 1) : result >> 1
      lat += dlat
      shift = 0
      result = 0
      do {
        if (i >= str.length) return null
        b = str.charCodeAt(i++) - 63
        if (Number.isNaN(b) || b < 0) return null
        result |= (b & 0x1f) << shift
        shift += 5
      } while (b >= 0x20)
      const dlng = result & 1 ? ~(result >> 1) : result >> 1
      lng += dlng
      out.push({ lat: lat / PRECISION, lng: lng / PRECISION })
    }
    return out
  } catch {
    return null
  }
}

/** Reduce la ruta a como mucho `max` puntos (muestreo uniforme, con primero y último). */
function downsampleRoute(route: LatLng[], max: number = MAX_ROUTE_POINTS): LatLng[] {
  if (!route || route.length <= max) return route || []
  const out: LatLng[] = []
  for (let i = 0; i < max; i++) {
    out.push(route[Math.round((i * (route.length - 1)) / (max - 1))])
  }
  return out
}

/** Recorta los primeros y últimos `meters` del trazo (auditor N1):
 *  el inicio/fin exacto puede ser la casa del usuario. Con menos
 *  de 4 puntos no hay tramo central seguro (cualquier tramo incluye
 *  un extremo), así que se devuelve `[]`: se comparte sin polilínea.
 *  Lo mismo con una ruta degenerada (distancia total 0: puntos
 *  idénticos = una ubicación exacta) y con una ruta de menos de
 *  `2 * meters` en total: en ella ningún punto está a ≥ `meters`
 *  de ambos extremos, así que compartir el tramo central seguiría
 *  acotando la casa a una manzana. Todo trazo compartido está de
 *  verdad a ≥ `meters` de ambos extremos. La distancia que se
 *  muestra sigue siendo la completa. */
export function trimRouteEnds(route: LatLng[], meters: number = SHARE_TRIM_METERS): LatLng[] {
  if (!route || route.length < 4) return []
  // Distancias acumuladas en METROS (haversineKm devuelve km).
  const cum: number[] = [0]
  for (let i = 1; i < route.length; i++) cum.push(cum[i - 1] + haversineKm(route[i - 1], route[i]) * 1000)
  const total = cum[cum.length - 1]
  if (total <= 2 * meters) return []
  let start = 0
  while (start < route.length - 1 && cum[start] < meters) start++
  let end = route.length - 1
  while (end > 0 && total - cum[end] < meters) end--
  if (start < end) return route.slice(start, end + 1)
  return []
}

// --- Marcador en el texto del post ---

export function buildRoutePostText(workout: Workout, note: string): string {
  // Al compartir se recorta el inicio/fin del trazo (auditor N1).
  const poly = encodePolyline(downsampleRoute(trimRouteEnds(workout.route ?? [])))
  const marker = `${ROUTE_MARKER_PREFIX}${workout.id}|${workout.sport}|${workout.distance_km ?? ''}|${workout.duration_min}|${workout.steps ?? ''}|${poly}]`
  const clean = note.trim()
  if (!clean) return marker
  const room = MAX_POST_CHARS - marker.length - 1
  if (room <= 0) return marker
  return `${marker}\n${clean.slice(0, room)}`
}

/** Texto de post para una ruta DIBUJADA (sin workout): mismo
 *  marcador `[recorrido:...]` que las rutas GPS, con id `ruta-<id>`
 *  y la duración ESTIMADA (distancia real por haversine × ritmo del
 *  deporte, ver routes.ts), no medida. La primera línea tras el
 *  marcador es el nombre que le puso el usuario; después va su nota
 *  (si escribió una). Al compartir se recorta el inicio/fin del
 *  trazo (auditor N1) y la publicación muestra nombre visible y
 *  fecha/hora (ver SHARE_PRIVACY_TEXT_DRAWN). */
export function buildDrawnRoutePostText(
  routeId: string,
  name: string,
  sport: string,
  distanceKm: number,
  estimatedMin: number,
  points: LatLng[],
  userNote: string,
): string {
  const poly = encodePolyline(downsampleRoute(trimRouteEnds(points)))
  const dist = Math.round(distanceKm * 10) / 10
  const marker = `${ROUTE_MARKER_PREFIX}ruta-${routeId}|${sport}|${dist}|${estimatedMin}||${poly}]`
  const cleanName = name.trim() || 'Mi ruta'
  const cleanNote = userNote.trim()
  const body = cleanNote ? `${cleanName}\n${cleanNote}` : cleanName
  const room = MAX_POST_CHARS - marker.length - 1
  if (room <= 0) return marker
  return `${marker}\n${body.slice(0, room)}`
}

export function parseRoutePost(text: string): ParsedRoutePost | null {
  if (!text || !text.startsWith(ROUTE_MARKER_PREFIX)) return null
  const end = text.indexOf(']', ROUTE_MARKER_PREFIX.length)
  if (end < 0) return null
  const parts = text.slice(ROUTE_MARKER_PREFIX.length, end).split('|')
  if (parts.length !== 6) return null
  const [workoutId, sport, dist, dur, steps, poly] = parts
  if (!workoutId || !sport) return null
  const distanceKm = dist === '' ? undefined : Number(dist)
  if (distanceKm !== undefined && Number.isNaN(distanceKm)) return null
  const durationMin = Number(dur)
  if (Number.isNaN(durationMin)) return null
  const stepsNum = steps === '' ? undefined : Number(steps)
  if (stepsNum !== undefined && Number.isNaN(stepsNum)) return null
  const route = poly ? decodePolyline(poly) : []
  if (route === null) return null
  return {
    workoutId,
    sport,
    distanceKm,
    durationMin,
    steps: stepsNum,
    route: route ?? [],
    note: text.slice(end + 1).trim(),
  }
}

/** El post de un recorrido, si es que lo es. */
export function findRoutePost(posts: Post[], workoutId: string): Post | undefined {
  return posts.find((p) => parseRoutePost(p.text)?.workoutId === workoutId)
}

/** Texto visible de un post: la nota del recorrido (o un resumen) en vez del marcador. */
export function postDisplayText(text: string): string {
  const route = parseRoutePost(text)
  if (!route) return text
  if (route.note) return route.note
  const dist = route.distanceKm != null ? ` · ${route.distanceKm} km` : ''
  return `Recorrido · ${route.sport}${dist} · ${route.durationMin} min`
}
