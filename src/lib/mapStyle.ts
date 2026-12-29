// Configuración centralizada del mapa deportivo de PULSO (MapLibre GL).
// - Fondo principal: Mapbox (vectorial, con token
//   VITE_MAPBOX_TOKEN): Streets v12 en tema claro y Dark v11 en
//   tema oscuro, recoloreados con la identidad PULSO. Si el token
//   falta o está vacío, el fondo deportivo usa OpenFreeMap Liberty
//   como respaldo honesto (publish.sh ya no deja publicar un
//   paquete por aire sin token: ver guarda Mapbox). NUNCA se escribe
//   un token literal en el repo.
// - Respaldo en cadena: Mapbox → OpenFreeMap Liberty → Esri satélite
//   (el oscuro queda como tercera opción manual). Ver lib/mapStyle y
//   components/MapView (fallbackToNext).
// - OJO: la URL corta de tiles de OpenFreeMap (planet/{z}/{x}/{y}.pbf)
//   devuelve 200 con 0 bytes; la plantilla vigente viene en el
//   TileJSON de https://tiles.openfreemap.org/planet (carpeta con
//   fecha). MapLibre la resuelve solo desde el style JSON, por eso
//   aquí solo se guarda la URL del estilo, no la de los tiles.
// - La primera carga de los tiles vectoriales tarda unos segundos en el
//   teléfono: eso NO es un error y NO dispara el respaldo.
import type { Map as MapLibreMap, RequestTransformFunction, StyleSpecification } from 'maplibre-gl'
import { setWorkerUrl } from 'maplibre-gl'
// El worker de MapLibre 6 es el que procesa los tiles vectoriales.
// Vite NO lo emite solo (la URL se arma en tiempo de ejecución dentro
// de MapLibre como './maplibre-gl-worker.mjs' junto al bundle), así que
// sin esto el mapa vectorial quedaba en blanco y solo los raster
// (oscuro / satélite, que no usan worker) se veían. Con ?url Vite emite
// el archivo con hash y setWorkerUrl apunta ahí antes de crear el mapa.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
setWorkerUrl(maplibreWorkerUrl)

export type Basemap = 'sport' | 'satellite' | 'dark'

export const BASEMAP_KEY = 'pulso_map_basemap'

export const LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'

/** Token de Mapbox (VITE_MAPBOX_TOKEN). Secreto de build: nunca se
 *  escribe un token literal en el repo. Si falta o está vacío, el
 *  fondo deportivo usa Liberty (OpenFreeMap) directo. */
export function mapboxToken(): string | undefined {
  const t = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined
  const token = t?.trim()
  return token ? token : undefined
}

const MAPBOX_STREETS_V12 = 'mapbox/streets-v12'
const MAPBOX_DARK_V11 = 'mapbox/dark-v11'

/** ¿El fondo deportivo actual es Mapbox (hay token)? */
export function sportStyleIsMapbox(): boolean {
  return mapboxToken() !== undefined
}

/** URL del estilo deportivo según el tema de la app: Mapbox
 *  Streets v12 en claro, Mapbox Dark v11 en oscuro, o Liberty
 *  (OpenFreeMap) si no hay token. Deportivo sigue el tema; el
 *  fondo manual «Oscuro» pide Dark siempre (ver styleFor). */
export function sportStyleUrl(dark = false): string {
  const token = mapboxToken()
  if (token) return `https://api.mapbox.com/styles/v1/${dark ? MAPBOX_DARK_V11 : MAPBOX_STREETS_V12}?access_token=${token}`
  return LIBERTY_STYLE_URL
}

/** URL del fondo manual «Oscuro»: Mapbox Dark v11 con token; sin
 *  token, null y styleFor cae al raster oscuro de Esri. */
export function darkStyleUrl(): string | null {
  const token = mapboxToken()
  if (!token) return null
  return `https://api.mapbox.com/styles/v1/${MAPBOX_DARK_V11}?access_token=${token}`
}

/** Reescribe URLs mapbox:// (estilos, fuentes, sprites, glifos y
 *  TileJSON) a https://api.mapbox.com/... con el token, y añade el
 *  token a cualquier URL de api.mapbox.com que venga sin él (tiles).
 *  Sin esto el estilo Mapbox sale en blanco: MapLibre no sabe
 *  resolver el esquema mapbox:// solo. Todo lo demás (Liberty,
 *  Esri, tiles propios) pasa tal cual: se devuelve undefined.
 *  Implementación propia en vez de instalar el paquete
 *  maplibregl-mapbox-request-transformer: menos dependencias y el
 *  comportamiento queda auditable aquí. Sin token no se reescribe
 *  nada (nunca se inventa un token). */
export const mapboxTransformRequest: RequestTransformFunction = (url, resourceType) => {
  const token = mapboxToken()
  if (!token) return undefined
  if (url.startsWith('mapbox://')) {
    const rest = url.slice('mapbox://'.length)
    if (rest.startsWith('styles/')) {
      return { url: `https://api.mapbox.com/styles/v1/${rest.slice('styles/'.length)}?access_token=${token}` }
    }
    if (rest.startsWith('fonts/')) {
      return { url: `https://api.mapbox.com/fonts/v1/${rest.slice('fonts/'.length)}?access_token=${token}` }
    }
    if (rest.startsWith('sprites/')) {
      // mapbox://sprites/mapbox/streets-v12.json →
      // https://api.mapbox.com/styles/v1/mapbox/streets-v12/sprite.json
      // En retina MapLibre pide el sprite @2x:
      // mapbox://sprites/mapbox/streets-v12@2x.json → …/sprite@2x.json
      // (el sufijo @2x va TRAS 'sprite', no tras el nombre del estilo:
      // …/streets-v12@2x/sprite.json da 404 y disparaba el respaldo).
      // Lo mismo vale para @3x/@4x y para el .png del sprite.
      const path = rest.slice('sprites/'.length)
      const dot = path.lastIndexOf('.')
      const noExt = dot >= 0 ? path.slice(0, dot) : path
      const ext = dot >= 0 ? path.slice(dot) : ''
      const scaleMatch = noExt.match(/(@\dx)$/)
      const scale = scaleMatch ? scaleMatch[1] : ''
      const base = scale ? noExt.slice(0, -scale.length) : noExt
      return { url: `https://api.mapbox.com/styles/v1/${base}/sprite${scale}${ext}?access_token=${token}` }
    }
    if (rest.startsWith('tiles/')) {
      return { url: `https://api.mapbox.com/v4/${rest.slice('tiles/'.length)}?access_token=${token}` }
    }
    // Fuente vectorial por nombre (p. ej. mapbox.mapbox-streets-v8):
    // MapLibre pide su TileJSON; Mapbox lo sirve en /v4/<nombre>.json.
    const suffix = resourceType === 'Source' && !rest.includes('.') ? '.json' : ''
    return { url: `https://api.mapbox.com/v4/${rest}${suffix}?access_token=${token}` }
  }
  if (url.startsWith('https://api.mapbox.com/') && !url.includes('access_token=')) {
    const sep = url.includes('?') ? '&' : '?'
    return { url: `${url}${sep}access_token=${token}` }
  }
  return undefined
}

/** Fondo principal para usuarios nuevos. */
const DEFAULT_BASEMAP: Basemap = 'sport'

/** A dónde cae el mapa en el último paso del respaldo en cadena
 *  (Mapbox → Liberty → satélite). */
export const SPORT_FALLBACK: Basemap = 'satellite'

/** Tiempo de espera antes de pasar al respaldo si el estilo
 *  deportivo no dibuja calles. 9 s (arreglo 2026-12-27): antes eran
 *  45 s + reintento de otros 45 s con un velo marfil tapando el
 *  mapa hasta ~90 s en LTE. Ahora la carga es una pastilla pequeña
 *  no bloqueante y, si Mapbox no dibuja en 9 s, se pasa a Liberty
 *  con aviso honesto y un reintento de Mapbox en segundo plano
 *  (precarga fuera de pantalla, sin tapar el respaldo). */
export const STYLE_LOAD_TIMEOUT_MS = 9000

/** Espera total si el estilo Mapbox YA llegó (style.load) pero los
 *  tiles tardan en LTE: Mapbox está respondiendo, así que se le da
 *  hasta ~20 s desde que empezó la carga antes de caer a Liberty.
 *  Si ni el estilo llegó, manda STYLE_LOAD_TIMEOUT_MS (9 s). Solo
 *  un tile real cancela la espera; style.load no confirma calles. */
export const STYLE_LOADED_TILE_TIMEOUT_MS = 20000

/** Espera de cada reintento de Mapbox en segundo plano (precarga
 *  fuera de pantalla mientras Liberty sigue visible). Más larga que
 *  la inicial porque no bloquea nada: si Mapbox dibuja un tile real
 *  en ese tiempo, el mapa cambia solo al fondo principal. */
export const MAPBOX_BACKGROUND_RETRY_TIMEOUT_MS = 45000

/** Mapbox es el fondo principal: tras caer a Liberty se insiste en
 *  segundo plano, pero con tope para no drenar datos/batería. */
export const MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS = 5

/** Pausa antes de los intentos 2..5. Crece para dar aire a LTE y
 *  no competir con el respaldo que Luis está viendo. */
export const MAPBOX_BACKGROUND_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000] as const

// Colores PULSO para la cartografía y las rutas.
export const ROUTE_CASING_COLOR = '#FFFFFF'
export const ROUTE_CASING_WIDTH = 9
export const ROUTE_COLOR = '#E8437A' // rosa PULSO (contrato de la maqueta)
export const ROUTE_WIDTH = 5
export const GUIDE_COLOR = '#A87FD1' // lila PULSO
export const GUIDE_WIDTH = 3
export const START_MARKER_COLOR = '#1F9D63' // verde inicio

function isValidBasemap(v: string | null): v is Basemap {
  return v === 'sport' || v === 'satellite' || v === 'dark'
}

/** Fondo inicial: la preferencia guardada manda (quien ya tenía
 *  'dark' o 'satellite' lo conserva); los usuarios nuevos ven 'sport'. */
export function resolveInitialBasemap(saved: string | null): Basemap {
  return isValidBasemap(saved) ? saved : DEFAULT_BASEMAP
}

// Parche de colores PULSO sobre el estilo ya cargado (Mapbox
// Streets v12 / Dark v11, o Liberty de respaldo). Defensivo por
// patrón de id + tipo de capa, no por una lista cerrada de ids:
// Streets, Dark y Liberty nombran parecido (water, road-*, park…)
// pero no idéntico, y una versión futura puede renombrar capas.
// Cada override va en try-catch con getLayer: si una capa no
// existe o su paint no admite el valor, se ignora sin romper el
// mapa. Nunca se tocan capas propias de PULSO (route/guide/draw).
type PulsoPalette = {
  background: string
  water: string
  waterway: string
  park: string
  wood: string
  sand: string
  building: string
  casing: string
  majorRoad: string
  minorRoad: string
  path: string
  rail: string
  label: string
  labelHalo: string
  waterLabel: string
}
const LIGHT_PALETTE: PulsoPalette = {
  background: '#FFF9F0', // marfil PULSO
  water: '#8FD8D2', // turquesa menos saturado que el #5ECFC7 anterior
  waterway: '#7CCFC9',
  park: '#CDE8C5', // menta PULSO
  wood: '#B7DFA8',
  sand: '#F6E7C8',
  building: '#F3E3D3',
  casing: '#DCC3AC', // borde cálido de calles
  majorRoad: '#F7B8C8', // avenidas rosa suave
  minorRoad: '#FFFFFF', // calles blancas sobre marfil
  path: '#F3D9C8',
  rail: '#D8C7D8',
  label: '#4A2E3F', // ciruela legible
  labelHalo: '#FFF9F0',
  waterLabel: '#1B5E5B',
}
const DARK_PALETTE: PulsoPalette = {
  background: '#1E141D', // ciruela PULSO
  water: '#123C42', // azul verdoso oscuro
  waterway: '#17525A',
  park: '#23402F',
  wood: '#1D3628',
  sand: '#3A2E2A',
  building: '#2A1E29',
  casing: '#241722',
  majorRoad: '#7A4358', // rosa tenue sobre ciruela
  minorRoad: '#3A2A38',
  path: '#4A3648',
  rail: '#5A4660',
  label: '#F7EDE4', // marfil
  labelHalo: '#1E141D',
  waterLabel: '#9AD6D0',
}

function paletteColorForLayer(id: string, type: string, pal: PulsoPalette): { prop: string; value: string } | null {
  const n = id.toLowerCase()
  if (type === 'background') return { prop: 'background-color', value: pal.background }
  if (type === 'fill' || type === 'fill-extrusion') {
    const fillProp = type === 'fill-extrusion' ? 'fill-extrusion-color' : 'fill-color'
    if (/(^|[-_])water($|[-_])|ocean|sea|lake|reservoir/.test(n)) return { prop: fillProp, value: pal.water }
    if (/park|grass|meadow|pitch|playground|cemetery|golf/.test(n)) return { prop: fillProp, value: pal.park }
    if (/wood|forest|scrub/.test(n)) return { prop: fillProp, value: pal.wood }
    if (/sand|beach/.test(n)) return { prop: fillProp, value: pal.sand }
    if (/building/.test(n)) return { prop: fillProp, value: pal.building }
    if (/landuse|landcover|residential|commercial|industrial|school|hospital/.test(n)) return { prop: fillProp, value: pal.background }
    return null
  }
  if (type === 'line') {
    if (/waterway|river|stream|canal/.test(n)) return { prop: 'line-color', value: pal.waterway }
    if (/casing|outline/.test(n) && /road|street|bridge|tunnel|motorway|trunk|primary|secondary|tertiary|minor|residential|service/.test(n)) {
      return { prop: 'line-color', value: pal.casing }
    }
    if (/motorway|trunk|primary/.test(n) && /road|street|bridge|tunnel|link/.test(n)) return { prop: 'line-color', value: pal.majorRoad }
    if (/secondary|tertiary/.test(n) && /road|street|bridge|tunnel|link/.test(n)) return { prop: 'line-color', value: pal.majorRoad }
    if (/path|footway|pedestrian|cycleway|track|steps/.test(n)) return { prop: 'line-color', value: pal.path }
    if (/rail|transit/.test(n)) return { prop: 'line-color', value: pal.rail }
    if (/minor|residential|service|street|road|bridge|tunnel/.test(n)) return { prop: 'line-color', value: pal.minorRoad }
    if (/building/.test(n)) return { prop: 'line-color', value: pal.casing }
    return null
  }
  if (type === 'symbol') {
    if (/water|ocean|sea|lake|river/.test(n)) return { prop: 'text-color', value: pal.waterLabel }
    if (/label|place|poi|road|street|settlement|state|country|airport|transit/.test(n)) return { prop: 'text-color', value: pal.label }
    return null
  }
  return null
}

/** Aplica la identidad PULSO (claro marfil/rosa o oscuro ciruela)
 *  sobre el estilo deportivo ya cargado. `variant` se conserva por
 *  compatibilidad de llamada; el parche por patrón cubre Mapbox y
 *  Liberty. En oscuro también recolorea Liberty si cayó al
 *  respaldo, para que el mapa siga el tema de la app. */
export function applyPulsoPaint(
  map: MapLibreMap,
  variant: 'mapbox' | 'liberty' = 'mapbox',
  dark = false,
): void {
  void variant
  const pal = dark ? DARK_PALETTE : LIGHT_PALETTE
  let layers: Array<{ id: string; type: string }> = []
  try {
    layers = (map.getStyle()?.layers ?? []) as Array<{ id: string; type: string }>
  } catch {
    return
  }
  for (const layer of layers) {
    if (layer.id === 'route' || layer.id === 'route-casing' || layer.id === 'guide' || layer.id === 'draw' || layer.id === 'draw-casing') continue
    const paint = paletteColorForLayer(layer.id, layer.type, pal)
    if (!paint) continue
    try {
      if (!map.getLayer(layer.id)) continue
      map.setPaintProperty(layer.id, paint.prop as Parameters<MapLibreMap['setPaintProperty']>[1], paint.value)
      if (layer.type === 'symbol') {
        try { map.setPaintProperty(layer.id, 'text-halo-color', pal.labelHalo) } catch { /* sin halo en esta capa */ }
        try { map.setPaintProperty(layer.id, 'text-halo-width', 1.2) } catch { /* sin halo en esta capa */ }
      }
    } catch {
      /* capa ausente o paint incompatible en esta versión: se ignora */
    }
  }
}

function esriStyle(sat: boolean): StyleSpecification {
  if (sat) {
    return {
      version: 8,
      sources: {
        'esri-sat': {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          attribution: '© Esri, Maxar, Earthstar Geographics',
        },
        'esri-sat-ref': {
          type: 'raster',
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
        },
      },
      layers: [
        { id: 'esri-sat', type: 'raster', source: 'esri-sat' },
        { id: 'esri-sat-ref', type: 'raster', source: 'esri-sat-ref' },
      ],
    }
  }
  return {
    version: 8,
    sources: {
      'esri-dark-base': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        attribution: '© Esri, HERE, Garmin, OpenStreetMap contributors',
      },
      'esri-dark-ref': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
      },
    },
    layers: [
      { id: 'esri-dark-base', type: 'raster', source: 'esri-dark-base' },
      { id: 'esri-dark-ref', type: 'raster', source: 'esri-dark-ref' },
    ],
  }
}

/** Estilo MapLibre para cada fondo. 'sport' (Deportivo) sigue el
 *  tema de la app: Mapbox Streets v12 en claro / Dark v11 en
 *  oscuro, o Liberty si no hay token. 'dark' (Oscuro manual) es
 *  Mapbox Dark v11 siempre con token, o el raster oscuro de Esri
 *  sin token. 'satellite' es Esri World Imagery. */
/** Respaldo del fondo manual Oscuro si Mapbox Dark no dibuja:
 *  raster oscuro de Esri (sin token). */
export function darkFallbackStyle(): StyleSpecification {
  return esriStyle(false)
}

export function styleFor(basemap: Basemap, dark = false): StyleSpecification | string {
  if (basemap === 'sport') return sportStyleUrl(dark)
  if (basemap === 'dark') return darkStyleUrl() ?? esriStyle(false)
  return esriStyle(true)
}
