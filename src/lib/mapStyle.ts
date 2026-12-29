// Configuración centralizada del mapa deportivo de PULSO (MapLibre GL).
// - Fondo principal: estilo PULSO generado localmente desde la base
//   OpenFreeMap Liberty vendorizada (lib/map/pulsoLibertyBase.json +
//   lib/map/pulsoMapStyle.ts, origen/licencias en lib/map/NOTICE.md).
//   Deportivo claro marfil sigue el tema de la app; «Oscuro ciruela»
//   es el mismo mapa vectorial siempre oscuro. Sin token y sin
//   descargar el JSON del estilo: tiles/sprite/glifos van a
//   tiles.openfreemap.org (TileJSON https://tiles.openfreemap.org/planet,
//   la plantilla fechada de tiles la resuelve MapLibre desde ahí; la
//   URL corta planet/{z}/{x}/{y}.pbf devuelve 200 con 0 bytes).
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

/** Watchdog único: 12 s sin primer tile real (con red y mapa visible)
 *  o errores de red repetidos antes de dibujar → satélite con aviso
 *  «Sin calles por ahora · Reintentar calles». Sin red no se cambia a
 *  satélite: también fallaría y el aviso mentiría. */
export const STYLE_LOAD_TIMEOUT_MS = 12000

/** Errores de tile por red acumulados antes de dibujar calles para
 *  reintentar el vector sin esperar los 12 s. Un tile bueno resetea. */
export const TILE_NETWORK_ERROR_LIMIT = 6

/** Reintentos automáticos del vector antes de caer a satélite.
 *  En LTE el TileJSON/sprite puede fallar una vez (status 0) o tardar
 *  más que el watchdog; recargar el estilo con diff:false vuelve a
 *  pedir TileJSON/tiles y conserva cámara/ruta/marcadores. El sprite
 *  o los glifos solos NO son fatales: las calles dibujan sin iconos. */
export const VECTOR_RETRY_DELAYS_MS = [1500, 4000, 9000] as const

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
// cacheados por tema: cambiar claro↔oscuro no re-descarga tiles
// (misma fuente) ni regenera el estilo en cada toque.
const styleCache = new Map<boolean, StyleSpecification>()
export function pulsoSportStyle(dark: boolean): StyleSpecification {
  let style = styleCache.get(dark)
  if (!style) {
    style = buildPulsoSportStyle(libertyBase as StyleBase, dark) as unknown as StyleSpecification
    styleCache.set(dark, style)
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
