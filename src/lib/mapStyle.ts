// Configuración centralizada del mapa deportivo de PULSO (MapLibre GL).
// - Fondo principal 1.0.40: Liberty URL directo, el respaldo que sí
//   cargaba en el A56 antes de eliminar Mapbox, recoloreado PULSO
//   tras style.load (applyPulsoPaint). Deportivo sigue el tema y
//   «Oscuro ciruela» usa la misma URL con paleta oscura. El estilo
//   generado vendorizado queda tras bandera apagada: no se promueve
//   sin captura A56 con style-load/primer-tile. Sin token; la
//   plantilla de tiles de la precarga no bloquea esta URL.
// - Satélite Esri World Imagery + referencia: opción manual y respaldo
//   si el vector no dibuja calles (ver components/MapView).
// - La primera carga de tiles tarda unos segundos en LTE: eso NO es
//   un error; el watchdog de 12 s sin primer tile real manda.
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import { setWorkerUrl } from 'maplibre-gl'
// El worker de MapLibre 6 procesa los tiles vectoriales. Vite NO lo
// emite solo (la URL se arma en runtime como './maplibre-gl-worker.mjs'
// junto al bundle), así que sin esto el mapa vectorial quedaba en
// blanco y solo el raster (satélite) se veía. Con ?url Vite emite el
// archivo con hash y setWorkerUrl apunta ahí antes de crear el mapa.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import libertyBase from './map/pulsoLibertyBase.json'
import { buildPulsoSportStyle } from './map/pulsoMapStyle'
import type { StyleBase } from './map/pulsoMapStyle'
import { getStoredTileTemplate } from './map/mapLoad'

setWorkerUrl(maplibreWorkerUrl)

export type Basemap = 'sport' | 'satellite' | 'dark'

export const BASEMAP_KEY = 'pulso_map_basemap'

export const LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'

/** Estilo generado PULSO: apagado en 1.0.40 hasta validar en A56. */
export const GENERATED_PULSO_STYLE_ENABLED = false

// Ruta/guía propias (spec §11.1), definidas en el módulo puro del
// estilo para que la prueba de Node las valide sin MapLibre.
export {
  ROUTE_CASING_WIDTH,
  ROUTE_WIDTH,
  GUIDE_CASING_WIDTH,
  GUIDE_WIDTH,
  routeColors,
} from './map/pulsoMapStyle'
export const START_MARKER_COLOR = '#1F9D63' // verde inicio

/** Watchdog progresivo (bug mapa frío 1.0.39, lógica en
 *  lib/map/mapLoad.ts): revisión a los 12 s sin primer tile real;
 *  con avance se extiende hasta 25 s totales en vez de recargar
 *  descartando el progreso. Sin red no se cambia a satélite:
 *  también fallaría y el aviso mentiría. */
export {
  STYLE_LOAD_MAX_MS,
  STYLE_LOAD_TIMEOUT_MS,
  VECTOR_RETRY_DELAYS_MS,
} from './map/mapLoad'

/** Errores de tile por red acumulados antes de dibujar calles para
 *  reintentar el vector sin esperar el watchdog. Un tile bueno resetea. */
export const TILE_NETWORK_ERROR_LIMIT = 6

function isValidBasemap(v: string | null): v is Basemap {
  return v === 'sport' || v === 'satellite' || v === 'dark'
}

/** Fondo inicial: la preferencia guardada manda (quien tenía 'dark'
 *  sigue en Oscuro ciruela, ahora vectorial; 'satellite' se conserva);
 *  primer uso sin preferencia: Deportivo PULSO. */
export function resolveInitialBasemap(saved: string | null): Basemap {
  return isValidBasemap(saved) ? saved : 'sport'
}

// Estilos generados bajo demanda desde una sola base vendorizada y
// cacheados por tema + plantilla de tiles: cambiar claro↔oscuro no
// re-descarga tiles (misma fuente) ni regenera el estilo en cada
// toque. Con plantilla fechada guardada (precarga idle) la fuente
// pide tiles directo, sin esperar el TileJSON en serie (1.0.39);
// si la plantilla se invalida, la clave cambia y se regenera con
// TileJSON.
const styleCache = new Map<string, StyleSpecification>()
export function pulsoSportStyle(dark: boolean): StyleSpecification {
  const tileTemplate = getStoredTileTemplate()
  const key = `${dark ? 'dark' : 'light'}:${tileTemplate ?? 'tilejson'}`
  let style = styleCache.get(key)
  if (!style) {
    style = buildPulsoSportStyle(
      libertyBase as StyleBase,
      dark,
      { tileTemplate },
    ) as unknown as StyleSpecification
    styleCache.set(key, style)
  }
  return style
}


// Parche de colores PULSO sobre Liberty ya cargado, recuperado del
// camino que funcionaba antes de eliminar Mapbox (58c6988) y
// adaptado sin proveedor: defensivo por patrón de id + tipo, cada
// override en try/catch; nunca toca capas propias route/guide/draw.
type PulsoPalette = {
  background: string; water: string; waterway: string; park: string
  wood: string; sand: string; building: string; casing: string
  majorRoad: string; minorRoad: string; path: string; rail: string
  label: string; labelHalo: string; waterLabel: string
}
const LIGHT_PALETTE: PulsoPalette = {
  background: '#FFF9F0', water: '#8FD8D2', waterway: '#7CCFC9',
  park: '#CDE8C5', wood: '#B7DFA8', sand: '#F6E7C8', building: '#F3E3D3',
  casing: '#DCC3AC', majorRoad: '#F7B8C8', minorRoad: '#FFFFFF',
  path: '#F3D9C8', rail: '#D8C7D8', label: '#4A2E3F',
  labelHalo: '#FFF9F0', waterLabel: '#1B5E5B',
}
const DARK_PALETTE: PulsoPalette = {
  background: '#1E141D', water: '#123C42', waterway: '#17525A',
  park: '#23402F', wood: '#1D3628', sand: '#3A2E2A', building: '#2A1E29',
  casing: '#4A3547', majorRoad: '#7A4358', minorRoad: '#3A2A38',
  path: '#4A3648', rail: '#5A4660', label: '#F7EDE4',
  labelHalo: '#1E141D', waterLabel: '#9AD6D0',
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
    if (/aeroway/.test(n)) return { prop: fillProp, value: pal.building }
    if (/wetland/.test(n)) return { prop: fillProp, value: pal.park }
    if (/ice/.test(n)) return { prop: fillProp, value: pal.water }
    if (/road_area/.test(n)) return { prop: fillProp, value: pal.minorRoad }
    if (/landuse|landcover|residential|commercial|industrial|school|hospital/.test(n)) return { prop: fillProp, value: pal.background }
    return null
  }
  if (type === 'line') {
    if (/waterway|river|stream|canal/.test(n)) return { prop: 'line-color', value: pal.waterway }
    if (/casing|outline/.test(n) && /road|street|bridge|tunnel|motorway|trunk|primary|secondary|tertiary|minor|residential|service/.test(n)) return { prop: 'line-color', value: pal.casing }
    if (/motorway|trunk|primary|secondary|tertiary/.test(n) && /road|street|bridge|tunnel|link/.test(n)) return { prop: 'line-color', value: pal.majorRoad }
    if (/path|footway|pedestrian|cycleway|track|steps/.test(n)) return { prop: 'line-color', value: pal.path }
    if (/rail|transit/.test(n)) return { prop: 'line-color', value: pal.rail }
    if (/minor|residential|service|street|road|bridge|tunnel/.test(n)) return { prop: 'line-color', value: pal.minorRoad }
    if (/boundary/.test(n)) return { prop: 'line-color', value: pal.rail }
    if (/park_outline/.test(n)) return { prop: 'line-color', value: pal.park }
    if (/aeroway/.test(n)) return { prop: 'line-color', value: pal.casing }
    if (/building/.test(n)) return { prop: 'line-color', value: pal.casing }
    return null
  }
  if (type === 'symbol') {
    if (/water|ocean|sea|lake|river/.test(n)) return { prop: 'text-color', value: pal.waterLabel }
    if (/shield/.test(n)) return null
    if (/label|place|poi|road|street|highway|settlement|state|country|airport|transit/.test(n)) return { prop: 'text-color', value: pal.label }
    return null
  }
  return null
}
/** Identidad PULSO claro marfil / oscuro ciruela sobre Liberty. */
export function applyPulsoPaint(map: MapLibreMap, dark = false): void {
  const pal = dark ? DARK_PALETTE : LIGHT_PALETTE
  let layers: Array<{ id: string; type: string }> = []
  try { layers = (map.getStyle()?.layers ?? []) as Array<{ id: string; type: string }> } catch { return }
  for (const layer of layers) {
    if (layer.id === 'natural_earth') {
      // Liberty trae relieve raster claro: en oscuro lava el ciruela.
      try { map.setLayoutProperty(layer.id, 'visibility', dark ? 'none' : 'visible') } catch { /* noop */ }
      continue
    }
    if (['route', 'route-casing', 'guide', 'draw', 'draw-casing'].includes(layer.id)) continue
    const paint = paletteColorForLayer(layer.id, layer.type, pal)
    if (!paint) continue
    try {
      if (!map.getLayer(layer.id)) continue
      map.setPaintProperty(layer.id, paint.prop as Parameters<MapLibreMap['setPaintProperty']>[1], paint.value)
      if (layer.type === 'symbol') {
        try { map.setPaintProperty(layer.id, 'text-halo-color', pal.labelHalo) } catch { /* sin halo */ }
        try { map.setPaintProperty(layer.id, 'text-halo-width', 1.2) } catch { /* sin halo */ }
      }
    } catch { /* capa/paint incompatible: se ignora sin romper el mapa */ }
  }
}

function esriSatelliteStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'PULSO Satélite Esri',
    sources: {
      'esri-sat': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© Esri, Maxar, Earthstar Geographics',
      },
      'esri-sat-ref': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© Esri, HERE, Garmin, OpenStreetMap contributors',
      },
    },
    layers: [
      { id: 'esri-sat', type: 'raster', source: 'esri-sat' },
      { id: 'esri-sat-ref', type: 'raster', source: 'esri-sat-ref' },
    ],
  }
}

/** Estilo MapLibre para cada fondo. Vector = Liberty URL directo
 *  (paint PULSO tras style.load); 'satellite' es Esri World Imagery. */
export function styleFor(basemap: Basemap, dark = false): StyleSpecification | string {
  if (basemap === 'satellite') return esriSatelliteStyle()
  if (!GENERATED_PULSO_STYLE_ENABLED) return LIBERTY_STYLE_URL
  return pulsoSportStyle(basemap === 'dark' ? true : dark)
}

/** ¿El fondo es vectorial PULSO (Deportivo u Oscuro ciruela)? */
export function isVectorBasemap(basemap: Basemap): basemap is 'sport' | 'dark' {
  return basemap === 'sport' || basemap === 'dark'
}
