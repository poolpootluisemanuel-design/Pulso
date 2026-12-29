// Configuración centralizada del mapa deportivo de PULSO (MapLibre GL).
// - Fondo principal: estilo PULSO generado localmente desde la base
//   OpenFreeMap Liberty vendorizada (lib/map/pulsoLibertyBase.json +
//   lib/map/pulsoMapStyle.ts, origen/licencias en lib/map/NOTICE.md).
//   Deportivo claro marfil sigue el tema de la app; «Oscuro ciruela»
//   es el mismo mapa vectorial siempre oscuro. Sin token y sin
//   descargar el JSON del estilo: tiles/sprite/glifos van a
//   tiles.openfreemap.org. La plantilla fechada de tiles se guarda
//   en localStorage (precarga idle, lib/map/mapLoad.ts) y se inyecta
//   como tiles:[...]; sin plantilla válida manda el TileJSON
//   https://tiles.openfreemap.org/planet (la URL corta
//   planet/{z}/{x}/{y}.pbf devuelve 200 con 0 bytes).
// - Satélite Esri World Imagery + referencia: opción manual y respaldo
//   si el vector no dibuja calles (ver components/MapView).
// - La primera carga de tiles tarda unos segundos en LTE: eso NO es
//   un error; el watchdog de 12 s sin primer tile real manda.
import type { StyleSpecification } from 'maplibre-gl'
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

/** Estilo MapLibre para cada fondo. 'sport' (Deportivo) sigue el tema
 *  de la app; 'dark' (Oscuro ciruela manual) es el vector PULSO oscuro
 *  siempre; 'satellite' es Esri World Imagery. */
export function styleFor(basemap: Basemap, dark = false): StyleSpecification {
  if (basemap === 'sport') return pulsoSportStyle(dark)
  if (basemap === 'dark') return pulsoSportStyle(true)
  return esriSatelliteStyle()
}

/** ¿El fondo es vectorial PULSO (Deportivo u Oscuro ciruela)? */
export function isVectorBasemap(basemap: Basemap): basemap is 'sport' | 'dark' {
  return basemap === 'sport' || basemap === 'dark'
}
