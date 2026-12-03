// Configuración centralizada del mapa deportivo de PULSO (MapLibre GL).
// - Fondo principal: Mapbox Streets v12 (vectorial, con token
//   VITE_MAPBOX_TOKEN). Si el token falta o está vacío, el fondo
//   deportivo usa OpenFreeMap Liberty directo: el build y la app NO
//   se rompen sin secreto (el secreto aún no existe en GitHub).
//   NUNCA se escribe un token literal en el repo.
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

/** ¿El fondo deportivo actual es Mapbox (hay token)? */
export function sportStyleIsMapbox(): boolean {
  return mapboxToken() !== undefined
}

/** URL del estilo deportivo: Mapbox Streets v12 con token, o Liberty
 *  (OpenFreeMap) si no hay token. */
export function sportStyleUrl(): string {
  const token = mapboxToken()
  if (token) return `https://api.mapbox.com/styles/v1/${MAPBOX_STREETS_V12}?access_token=${token}`
  return LIBERTY_STYLE_URL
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

/** Tiempo de espera antes de considerar que el estilo deportivo no
 *  cargó (la primera carga tarda unos segundos; no confundir una
 *  manzana sin edificios dibujados con un error de tiles). 45 s: en
 *  el teléfono la primera carga de Mapbox tardó más de 20 s y caía
 *  al respaldo sin haber fallado de verdad. */
export const STYLE_LOAD_TIMEOUT_MS = 45000

// Colores PULSO para la cartografía y las rutas.
export const ROUTE_CASING_COLOR = '#FFFFFF'
export const ROUTE_CASING_WIDTH = 9
export const ROUTE_COLOR = '#E8437A' // rosa PULSO (contrato de la maqueta)
export const ROUTE_WIDTH = 5
export const GUIDE_COLOR = '#A87FD1' // lila PULSO
export const GUIDE_WIDTH = 3
export const START_MARKER_COLOR = '#1F9D63' // verde inicio
const WATER_COLOR = '#5ECFC7' // mar turquesa
const PARK_COLOR = '#CDE8C5' // parques verde menta PULSO
const WOOD_COLOR = '#B7DFA8' // bosques

function isValidBasemap(v: string | null): v is Basemap {
  return v === 'sport' || v === 'satellite' || v === 'dark'
}

/** Fondo inicial: la preferencia guardada manda (quien ya tenía
 *  'dark' o 'satellite' lo conserva); los usuarios nuevos ven 'sport'. */
export function resolveInitialBasemap(saved: string | null): Basemap {
  return isValidBasemap(saved) ? saved : DEFAULT_BASEMAP
}

// Parche de colores PULSO sobre el estilo deportivo (Mapbox Streets
// v12, con Liberty como respaldo). 'water' y 'waterway' coinciden en
// ambos estilos; los overrides de Liberty (parques menta, bosques y
// ríos turquesa) SOLO se aplican cuando la variante activa es Liberty:
// en Streets v12 esas capas tienen otros ids y los colores propios
// de Mapbox se conservan. Ids de Liberty verificados en su style JSON
// (2026-11-19, 111 capas). Si una versión futura del estilo cambia
// un id, ese parche se ignora sin romper nada (getLayer + try-catch).
type PaintOverride = { layer: string; prop: 'fill-color' | 'line-color'; value: string }
const PULSO_PAINT_OVERRIDES: PaintOverride[] = [
  { layer: 'water', prop: 'fill-color', value: WATER_COLOR },
  { layer: 'waterway', prop: 'line-color', value: WATER_COLOR },
]
// Solo Liberty: en el Deportivo anterior (Liberty) estos eran los
// colores de parques, hierba, bosques y ríos; al pasar a Mapbox se
// borraron y el respaldo Liberty perdió el toque PULSO.
const LIBERTY_PAINT_OVERRIDES: PaintOverride[] = [
  { layer: 'waterway_river', prop: 'line-color', value: WATER_COLOR },
  { layer: 'waterway_other', prop: 'line-color', value: WATER_COLOR },
  { layer: 'waterway_tunnel', prop: 'line-color', value: WATER_COLOR },
  { layer: 'park', prop: 'fill-color', value: PARK_COLOR },
  { layer: 'landcover_grass', prop: 'fill-color', value: PARK_COLOR },
  { layer: 'landcover_wood', prop: 'fill-color', value: WOOD_COLOR },
]

/** Aplica los colores PULSO sobre un estilo deportivo ya cargado
 *  (Mapbox Streets v12 o Liberty). `variant` distingue la variante
 *  activa: los overrides de Liberty solo se aplican con Liberty. */
export function applyPulsoPaint(map: MapLibreMap, variant: 'mapbox' | 'liberty' = 'mapbox'): void {
  const overrides = variant === 'liberty'
    ? [...PULSO_PAINT_OVERRIDES, ...LIBERTY_PAINT_OVERRIDES]
    : PULSO_PAINT_OVERRIDES
  for (const o of overrides) {
    try {
      if (map.getLayer(o.layer)) map.setPaintProperty(o.layer, o.prop, o.value)
    } catch {
      /* capa ausente en esta versión del estilo: se ignora */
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

/** Estilo MapLibre para cada fondo. 'sport' es Mapbox Streets v12
 *  con token, o la URL de Liberty si no hay token (MapLibre descarga
 *  el JSON y resuelve sus fuentes solo, con mapboxTransformRequest
 *  para las URLs mapbox://). */
export function styleFor(basemap: Basemap): StyleSpecification | string {
  if (basemap === 'sport') return sportStyleUrl()
  return esriStyle(basemap === 'satellite')
}
