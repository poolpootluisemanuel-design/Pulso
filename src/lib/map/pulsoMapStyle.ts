// Estilo cartográfico PULSO generado desde la base Liberty vendorizada
// (pulsoLibertyBase.json, origen y licencias en NOTICE.md).
//
// Una sola base genera las dos variantes: Deportivo claro marfil y
// Deportivo oscuro ciruela. No es un recoloreado por regex en runtime:
// aquí se fijan paleta, jerarquía y anchos por clase/zoom, etiquetas en
// español (name:es), POI deportivos antes que comercios, edificios
// 2D/3D y orden de capas, según la spec del mapa sin Mapbox §11
// (el anexo prevalece). Tiles, sprite y glifos siguen en OpenFreeMap;
// el JSON del estilo ya no se descarga al abrir el mapa.
//
// Este módulo es puro (sin MapLibre ni JSON importado) para que la
// prueba de estilo corra en Node: scripts/test-pulso-map-style.mjs.

export type StyleLayer = {
  id: string
  type: string
  source?: string
  'source-layer'?: string
  minzoom?: number
  maxzoom?: number
  filter?: unknown
  layout?: Record<string, unknown>
  paint?: Record<string, unknown>
}

export type StyleBase = {
  version: number
  name?: string
  metadata?: Record<string, unknown>
  sources: Record<string, Record<string, unknown>>
  sprite?: string
  glyphs?: string
  layers: StyleLayer[]
}

export const PULSO_STYLE_VERSION = '1.0.37-2'
export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet'
export const OPENFREEMAP_SPRITE_URL = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm'
export const OPENFREEMAP_GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
/** Plantilla fechada de tiles de OpenFreeMap (la que resuelve el
 *  TileJSON). Solo se inyecta en el estilo si tiene esta forma exacta;
 *  cualquier otra cosa vuelve al TileJSON (bug mapa frío 1.0.39). */
export function isValidTileTemplate(template: unknown): template is string {
  return typeof template === 'string' &&
    /^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/\{z\}\/\{x\}\/\{y\}\.pbf$/.test(template)
}

export const OPENFREEMAP_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> ' +
  'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'

// Ruta/guía/dibujo propios (spec §11.1): ruta 11/6, guía 6/3.5
// punteada lila con casing; el sendero del mapa es menta, nunca lila.
export const ROUTE_CASING_WIDTH = 11
export const ROUTE_WIDTH = 6
export const GUIDE_CASING_WIDTH = 6
export const GUIDE_WIDTH = 3.5
export function routeColors(dark: boolean, satellite = false): { casing: string; line: string; guideCasing: string; guide: string; penalized: string } {
  // Penalizado (1.0.41): azul fuerte, distinto de la rosa de ruta, la
  // lila de guía y el punto GPS; en oscuro/satélite va más claro.
  const base = dark
    ? { casing: '#FFF9F0', line: '#F06292', guideCasing: '#1E141D', guide: '#C9A0E8', penalized: '#4D8DFF' }
    : { casing: '#FFFFFF', line: '#E8437A', guideCasing: '#FFF9F0', guide: '#8B5FC7', penalized: '#2563EB' }
  // Sobre satélite (mar azul) el penalizado va claro como en oscuro.
  return satellite ? { ...base, penalized: '#4D8DFF' } : base
}

type Palette = {
  background: string
  urban: string
  water: string
  waterDeep: string
  coast: string
  waterway: string
  sand: string
  park: string
  parkOutline: string
  wood: string
  grass: string
  wetland: string
  ice: string
  pitch: string
  pitchOutline: string
  track: string
  trackOutline: string
  cemetery: string
  hospital: string
  school: string
  building: string
  buildingOutline: string
  building3dLow: string
  building3dMid: string
  building3dHigh: string
  building3dOpacity: number
  aeroway: string
  runway: string
  boundary: string
  rail: string
  path: string
  pathLabel: string
  label: string
  labelSecondary: string
  halo: string
  haloWidth: number
  waterLabel: string
  parkLabel: string
  poiSportBg: string
  poiSportStroke: string
  oneway: string
  onewayOpacity: number
  roads: Record<string, { fill: string; casing: string }>
}

const LIGHT: Palette = {
  background: '#FFF9F0',
  urban: '#FFF3E2',
  water: '#63C2BE',
  waterDeep: '#4FA8A8',
  coast: '#3E9A96',
  waterway: '#4FA8A8',
  sand: '#F6E7C8',
  park: '#B9DFA9',
  parkOutline: '#7CB86B',
  wood: '#A9D69B',
  grass: '#C4E6B2',
  wetland: '#8FC7A0',
  ice: '#EAF6F5',
  pitch: '#BFE3B4',
  pitchOutline: '#7CB86B',
  track: '#E8B48F',
  trackOutline: '#C97E4E',
  cemetery: '#DCE8D2',
  hospital: '#F6D9DE',
  school: '#F3E8C8',
  building: '#F3E3D3',
  buildingOutline: '#E0C6AE',
  building3dLow: '#EFD8C4',
  building3dMid: '#E7C8AC',
  building3dHigh: '#E3BFA4',
  building3dOpacity: 0.72,
  aeroway: '#EDE4D8',
  runway: '#D8CBBB',
  boundary: '#C9A8B8',
  rail: '#C9B8D4',
  path: '#4E937A',
  pathLabel: '#2F6B54',
  label: '#3A2E35',
  labelSecondary: '#5C4A54',
  halo: '#FFF9F0',
  haloWidth: 1.4,
  waterLabel: '#0F4F4C',
  parkLabel: '#2F6B54',
  poiSportBg: '#FFF9F0',
  poiSportStroke: '#E8437A',
  oneway: '#8A6D5A',
  onewayOpacity: 0.55,
  roads: {
    motorway: { fill: '#F2A65B', casing: '#D98E5F' },
    trunk: { fill: '#F3B27E', casing: '#D98E5F' },
    secondary: { fill: '#F6CFA3', casing: '#E0AA7E' },
    minor: { fill: '#FFFFFF', casing: '#D8BFA6' },
    service: { fill: '#FFF6EA', casing: '#E4D2BE' },
  },
}

const DARK: Palette = {
  background: '#1E141D',
  urban: '#241722',
  water: '#123C42',
  waterDeep: '#0F3238',
  coast: '#2A6B6B',
  waterway: '#17525A',
  sand: '#3A2E2A',
  park: '#23402F',
  parkOutline: '#3E6B4A',
  wood: '#1D3628',
  grass: '#26452F',
  wetland: '#1B3A34',
  ice: '#22333A',
  pitch: '#2B4A34',
  pitchOutline: '#A9D69B',
  track: '#6B4638',
  trackOutline: '#A9714B',
  cemetery: '#26352A',
  hospital: '#3D2730',
  school: '#3A3226',
  building: '#2A1E29',
  buildingOutline: '#3D2C3B',
  building3dLow: '#342634',
  building3dMid: '#3F2E3E',
  building3dHigh: '#4A3648',
  building3dOpacity: 0.78,
  aeroway: '#2E2430',
  runway: '#45384A',
  boundary: '#6B4A63',
  rail: '#5A4660',
  path: '#9AD6C0',
  pathLabel: '#9AD6C0',
  label: '#F7EDE4',
  labelSecondary: '#CBB8C6',
  halo: '#1E141D',
  haloWidth: 1.6,
  waterLabel: '#9AD6D0',
  parkLabel: '#A9D69B',
  poiSportBg: '#3A2A38',
  poiSportStroke: '#9AD6C0',
  oneway: '#CBB8C6',
  onewayOpacity: 0.55,
  roads: {
    motorway: { fill: '#8A5248', casing: '#120B12' },
    trunk: { fill: '#7A4A4A', casing: '#120B12' },
    secondary: { fill: '#5F3D42', casing: '#2A1A24' },
    minor: { fill: '#3A2A38', casing: '#4A3547' },
    service: { fill: '#332633', casing: '#44303F' },
  },
}

// Anchos casing/relleno por clase y zoom (spec §11.2). Interpolación
// exponencial entre paradas; z19 es sobrezoom del tile z14.
const ROAD_WIDTHS: Record<string, { casing: Array<[number, number]>; fill: Array<[number, number]>; minzoom: number }> = {
  motorway: {
    casing: [[5, 1.2], [8, 2.5], [10, 3.5], [12, 5], [14, 8], [15, 10.5], [16, 13], [17, 16], [19, 20]],
    fill: [[5, 0.8], [8, 1.8], [10, 2.5], [12, 3.5], [14, 6], [15, 8], [16, 10], [17, 12.5], [19, 15.5]],
    minzoom: 5,
  },
  trunk: {
    casing: [[5, 0.8], [8, 2], [10, 3], [12, 4.5], [14, 7], [15, 9], [16, 11], [17, 14], [19, 17]],
    fill: [[5, 0.5], [8, 1.4], [10, 2], [12, 3], [14, 5], [15, 6.5], [16, 8], [17, 10.5], [19, 13]],
    minzoom: 5,
  },
  secondary: {
    casing: [[8, 1.2], [10, 2], [12, 3], [14, 5.5], [15, 7.5], [16, 9], [17, 11.5], [19, 14]],
    fill: [[8, 0.8], [10, 1.4], [12, 2], [14, 4], [15, 5.5], [16, 6.5], [17, 8.5], [19, 10.5]],
    minzoom: 8,
  },
  minor: {
    casing: [[12, 0], [13, 2], [14, 3.5], [15, 5.5], [16, 7], [17, 9], [19, 11]],
    fill: [[12, 0], [13, 1.4], [14, 2.5], [15, 4], [16, 5], [17, 6.5], [19, 8]],
    minzoom: 12,
  },
  service: {
    casing: [[14, 2.5], [15, 4], [16, 5], [17, 6.5], [19, 8]],
    fill: [[14, 1.5], [15, 2.5], [16, 3.5], [17, 4.5], [19, 5.5]],
    minzoom: 14,
  },
  path: {
    casing: [[13.5, 2.2], [14, 2.5], [15, 3], [16, 3.5], [17, 4], [19, 4.5]],
    fill: [[13.5, 1.2], [14, 1.5], [15, 2], [16, 2.5], [17, 3], [19, 3.5]],
    minzoom: 13.5,
  },
}

function widthExpr(stops: Array<[number, number]>, offset = 0): unknown[] {
  const out: unknown[] = ['interpolate', ['exponential', 1.2], ['zoom']]
  for (const [z, w] of stops) out.push(z, Math.max(0, w + offset))
  return out
}

function sizeExpr(stops: Array<[number, number]>): unknown[] {
  const out: unknown[] = ['interpolate', ['linear'], ['zoom']]
  for (const [z, s] of stops) out.push(z, s)
  return out
}

/** Nombre en español: name:es no vacío → name → name_en (spec §11.4).
 *  Solo para capas de la lista blanca; nunca escudos ref ni códigos. */
export function nameEsExpr(): unknown[] {
  return [
    'case',
    ['all', ['has', 'name:es'], ['!=', ['get', 'name:es'], '']],
    ['get', 'name:es'],
    ['all', ['has', 'name'], ['!=', ['get', 'name'], '']],
    ['get', 'name'],
    ['coalesce', ['get', 'name_en'], ''],
  ]
}

function roadClassOf(id: string): string | null {
  if (id.includes('motorway_link')) return 'trunk'
  if (id.includes('service_track')) return 'service'
  if (id.includes('path_pedestrian')) return 'path'
  if (id.includes('secondary_tertiary')) return 'secondary'
  if (id.includes('trunk_primary')) return 'trunk'
  if (id.includes('motorway')) return 'motorway'
  if (id.includes('_link')) return 'secondary'
  if (id.includes('street') || id.includes('minor')) return 'minor'
  return null
}

function isRail(id: string): boolean {
  return id.includes('major_rail') || id.includes('transit_rail')
}

function applyRoad(layer: StyleLayer, pal: Palette): void {
  const id = layer.id
  layer.layout = { ...(layer.layout ?? {}), 'line-join': 'round', 'line-cap': 'round' }
  if (isRail(id)) {
    const hatching = id.includes('hatching')
    layer.paint = {
      'line-color': pal.rail,
      'line-width': widthExpr([[10, 0.6], [14, 0.9], [16, 1.2], [19, 1.6]]),
      'line-opacity': hatching ? 0.7 : 0.9,
      ...(hatching ? { 'line-dasharray': [0.4, 2.2] } : {}),
    }
    return
  }
  const cls = roadClassOf(id)
  if (!cls) return
  const widths = ROAD_WIDTHS[cls]
  const casing = id.endsWith('_casing')
  const tunnel = id.startsWith('tunnel_')
  const bridge = id.startsWith('bridge_')
  // Enlaces conservan su entrada tardía de Liberty; el resto manda §11.2.
  if (!id.includes('_link')) layer.minzoom = widths.minzoom
  else if (layer.minzoom === undefined) layer.minzoom = 12
  if (cls === 'path') {
    layer.paint = casing
      ? {
          'line-color': pal.path,
          'line-width': widthExpr(widths.casing),
          'line-opacity': 0.35,
        }
      : {
          'line-color': pal.path,
          'line-width': widthExpr(widths.fill),
          'line-dasharray': [1.6, 1.1],
          'line-opacity': tunnel ? 0.55 : 0.95,
        }
    return
  }
  const colors = pal.roads[cls]
  layer.paint = {
    'line-color': casing ? colors.casing : colors.fill,
    // Puente: mismo ancho de clase con casing más marcado (+1 px).
    'line-width': widthExpr(casing ? widths.casing : widths.fill, casing && bridge ? 1 : 0),
    'line-opacity': tunnel ? (casing ? 0.5 : 0.6) : 1,
    ...(tunnel && !casing ? { 'line-dasharray': [2.2, 1.4] } : {}),
  }
}

function setLabel(
  layer: StyleLayer,
  pal: Palette,
  opts: {
    size: unknown
    font?: string
    color?: string
    haloWidth?: number
    spacing?: number
    padding?: number
    maxWidth?: number
    letterSpacing?: number
    transform?: string
  },
): void {
  layer.layout = {
    ...(layer.layout ?? {}),
    'text-field': nameEsExpr(),
    'text-font': [opts.font ?? 'Noto Sans Regular'],
    'text-size': opts.size,
    ...(opts.spacing !== undefined ? { 'symbol-spacing': opts.spacing } : {}),
    ...(opts.padding !== undefined ? { 'text-padding': opts.padding } : {}),
    ...(opts.maxWidth !== undefined ? { 'text-max-width': opts.maxWidth } : {}),
    ...(opts.letterSpacing !== undefined ? { 'text-letter-spacing': opts.letterSpacing } : {}),
    ...(opts.transform !== undefined ? { 'text-transform': opts.transform } : {}),
  }
  layer.paint = {
    'text-color': opts.color ?? pal.label,
    'text-halo-color': pal.halo,
    'text-halo-width': opts.haloWidth ?? pal.haloWidth,
    'text-halo-blur': 0.5,
  }
}

// --- POI PULSO: deporte > exterior > orientación > comercio (z17) ---
const POINT_GEOM: unknown[] = ['match', ['geometry-type'], ['MultiPoint', 'Point'], true, false]
function classIn(list: string[]): unknown[] {
  return ['match', ['get', 'class'], list, true, false]
}
function subclassIn(list: string[]): unknown[] {
  return ['match', ['get', 'subclass'], list, true, false]
}
const SPORT_CLASSES = ['stadium', 'swimming', 'golf']
const SPORT_SUBCLASSES = [
  'sports_centre', 'pitch', 'track', 'swimming_pool', 'fitness_centre',
  'stadium', 'soccer', 'american_football', 'tennis', 'basketball',
  'baseball', 'running', 'cycling', 'ice_rink', 'skateboard', 'gymnastics',
]
// Parque y playa NO van aquí: los nombra pulso-park-label desde la
// capa park (polígono). Si también salieran como POI, el mismo
// «Playa Norte» se etiquetaría dos veces (compuerta 2026-12-29).
const OUTDOOR_CLASSES = ['harbor']
const OUTDOOR_SUBCLASSES = [
  'marina', 'viewpoint', 'camp_site', 'picnic_site', 'ferry_terminal', 'harbor',
]
const ORIENT_CLASSES = [
  'school', 'college', 'hospital', 'place_of_worship', 'town_hall', 'library',
  'police', 'fire_station', 'post', 'embassy', 'attraction', 'monument',
  'museum', 'zoo', 'aquarium', 'fuel', 'parking',
]
function sportFilter(): unknown[] {
  return ['any', classIn(SPORT_CLASSES), subclassIn(SPORT_SUBCLASSES)]
}
function outdoorFilter(): unknown[] {
  return ['any', classIn(OUTDOOR_CLASSES), subclassIn(OUTDOOR_SUBCLASSES)]
}
function parkBeachFilter(): unknown[] {
  return ['any', classIn(['park']), subclassIn(['beach'])]
}
function orientFilter(): unknown[] {
  return [
    'any',
    classIn(ORIENT_CLASSES),
    ['all', ['==', ['get', 'class'], 'grocery'], ['==', ['get', 'subclass'], 'marketplace']],
  ]
}
function notFilter(inner: unknown[]): unknown[] {
  return ['!', inner]
}

// Iconos del sprite ofm_f384 verificados el 2026-12-29. Clases sin
// icono propio caen a un icono cercano; icon-optional deja el texto.
const ICON_BY_SUBCLASS: Record<string, string> = {
  soccer: 'soccer_11', pitch: 'pitch_11', track: 'pitch_11',
  sports_centre: 'stadium_11', stadium: 'stadium_11',
  swimming_pool: 'swimming_11', fitness_centre: 'heart_11',
  tennis: 'tennis_11', basketball: 'basketball_11', baseball: 'baseball_11',
  american_football: 'american_football_11', cycling: 'bicycle_11',
  running: 'pitch_11', marina: 'harbor_11', ferry_terminal: 'ferry_11',
  beach: 'water_11', viewpoint: 'attraction_11', camp_site: 'campsite_11',
  picnic_site: 'picnic_site_11', marketplace: 'grocery_11',
  florist: 'florist', furniture: 'furniture',
}
const ICON_BY_CLASS: Record<string, string> = {
  stadium: 'stadium_11', swimming: 'swimming_11', golf: 'golf_11',
  park: 'park_11', harbor: 'harbor_11', school: 'school_11',
  college: 'college_11', hospital: 'hospital_11',
  place_of_worship: 'place_of_worship_11', town_hall: 'town_hall_11',
  library: 'library_11', police: 'police_11', fire_station: 'fire_station_11',
  post: 'post_11', embassy: 'embassy_11', attraction: 'attraction_11',
  monument: 'monument_11', museum: 'museum_11', zoo: 'zoo_11',
  aquarium: 'aquarium_11', fuel: 'fuel_11', parking: 'parking_11',
  shop: 'shop_11', grocery: 'grocery_11', lodging: 'lodging_11',
  restaurant: 'restaurant_11', fast_food: 'fast_food_11', cafe: 'cafe_11',
  bar: 'bar_11', beer: 'beer_11', pharmacy: 'pharmacy_11', bank: 'bank_11',
  clothing_store: 'clothing_store_11', alcohol_shop: 'alcohol_shop_11',
  bakery: 'bakery_11', butcher: 'butcher_11', ice_cream: 'ice_cream_11',
  cinema: 'cinema_11', theatre: 'theatre_11', bus: 'bus_11',
  rail: 'railway_11', airport: 'airport_11',
}
function iconExpr(): unknown[] {
  const sub: unknown[] = ['match', ['get', 'subclass']]
  for (const [k, v] of Object.entries(ICON_BY_SUBCLASS)) sub.push(k, v)
  const cls: unknown[] = ['match', ['get', 'class']]
  for (const [k, v] of Object.entries(ICON_BY_CLASS)) cls.push(k, v)
  cls.push('marker_11')
  sub.push(cls)
  return sub
}

function poiLayer(
  id: string,
  pal: Palette,
  opts: { minzoom: number; maxzoom?: number; filter: unknown[]; textSize: number; iconSize: number; color?: string; iconOnly?: boolean; textOffset?: number; iconAllowOverlap?: boolean },
): StyleLayer {
  return {
    id,
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': 'poi',
    minzoom: opts.minzoom,
    ...(opts.maxzoom !== undefined ? { maxzoom: opts.maxzoom } : {}),
    filter: opts.filter,
    layout: {
      'icon-image': iconExpr(),
      'icon-size': opts.iconSize,
      'icon-optional': true,
      // Deporte: el icono nunca cede a la colisión, porque su círculo
      // de fondo (capa circle, sin colisión) se dibuja siempre; sin
      // esto quedaban círculos vacíos. El texto sí cede (text-optional).
      ...(opts.iconAllowOverlap ? { 'icon-allow-overlap': true } : {}),
      'icon-padding': 2,
      'symbol-sort-key': ['get', 'rank'],
      ...(opts.iconOnly
        ? {}
        : {
            'text-field': nameEsExpr(),
            'text-font': ['Noto Sans Regular'],
            'text-size': opts.textSize,
            'text-anchor': 'top',
            'text-offset': [0, opts.textOffset ?? 0.7],
            'text-max-width': 8,
            'text-padding': 2,
            'text-optional': true,
          }),
    },
    paint: {
      'text-color': opts.color ?? pal.labelSecondary,
      'text-halo-color': pal.halo,
      'text-halo-width': pal.haloWidth,
      'text-halo-blur': 0.5,
    },
  }
}

function poiLayers(pal: Palette): StyleLayer[] {
  const rankLt20: unknown[] = ['<', ['get', 'rank'], 20]
  const rankGe20: unknown[] = ['>=', ['get', 'rank'], 20]
  const sportBg = (id: string, minzoom: number, rank: unknown[]): StyleLayer => ({
    id,
    type: 'circle',
    source: 'openmaptiles',
    'source-layer': 'poi',
    minzoom,
    filter: ['all', POINT_GEOM, sportFilter(), rank],
    paint: {
      'circle-radius': sizeExpr([[14.5, 9.5], [17, 11]]),
      'circle-color': pal.poiSportBg,
      'circle-stroke-color': pal.poiSportStroke,
      'circle-stroke-width': 1.5,
      'circle-opacity': 0.95,
    },
  })
  const commerceFilter: unknown[] = [
    'all',
    POINT_GEOM,
    notFilter(sportFilter()),
    notFilter(outdoorFilter()),
    notFilter(parkBeachFilter()),
    notFilter(orientFilter()),
    notFilter(classIn(['airport', 'bus', 'rail'])),
  ]
  // Orden = prioridad de colisión creciente: comercio cede, deporte gana.
  return [
    poiLayer('pulso-poi-commerce', pal, {
      minzoom: 17, filter: commerceFilter, textSize: 11, iconSize: 0.85,
    }),
    poiLayer('pulso-poi-orient', pal, {
      minzoom: 16, filter: ['all', POINT_GEOM, orientFilter(), rankLt20], textSize: 11.5, iconSize: 0.95,
    }),
    poiLayer('pulso-poi-orient-z17', pal, {
      minzoom: 17, filter: ['all', POINT_GEOM, orientFilter(), rankGe20], textSize: 11.5, iconSize: 0.95,
    }),
    poiLayer('pulso-poi-outdoor', pal, {
      minzoom: 15, filter: ['all', POINT_GEOM, outdoorFilter(), rankLt20], textSize: 11.5, iconSize: 1,
      color: pal.parkLabel,
    }),
    poiLayer('pulso-poi-outdoor-z17', pal, {
      minzoom: 17, filter: ['all', POINT_GEOM, outdoorFilter(), rankGe20], textSize: 11.5, iconSize: 1,
      color: pal.parkLabel,
    }),
    sportBg('pulso-poi-sport-bg', 14.5, rankLt20),
    sportBg('pulso-poi-sport-bg-z17', 17, rankGe20),
    // Mismo filtro que su círculo de fondo en cada banda de zoom:
    // icono y círculo nacen y mueren juntos, nunca círculo vacío.
    poiLayer('pulso-poi-sport-icon', pal, {
      minzoom: 14.5, maxzoom: 15,
      filter: ['all', POINT_GEOM, sportFilter(), rankLt20],
      textSize: 11.5, iconSize: 1, iconOnly: true, iconAllowOverlap: true,
    }),
    poiLayer('pulso-poi-sport', pal, {
      minzoom: 15, filter: ['all', POINT_GEOM, sportFilter(), rankLt20],
      textSize: 11.5, iconSize: 1, color: pal.label,
      iconAllowOverlap: true, textOffset: 1.2,
    }),
    poiLayer('pulso-poi-sport-z17', pal, {
      minzoom: 17, filter: ['all', POINT_GEOM, sportFilter(), rankGe20],
      textSize: 11.5, iconSize: 1, color: pal.label,
      iconAllowOverlap: true, textOffset: 1.2,
    }),
    {
      // Nombre de parque/playa como orientación desde z15 (spec §11.4).
      id: 'pulso-park-label',
      type: 'symbol',
      source: 'openmaptiles',
      'source-layer': 'park',
      minzoom: 15,
      filter: ['any', ['all', ['has', 'name'], ['!=', ['get', 'name'], '']], ['all', ['has', 'name:es'], ['!=', ['get', 'name:es'], '']]],
      layout: {
        'text-field': nameEsExpr(),
        'text-font': ['Noto Sans Regular'],
        'text-size': 11.5,
        'text-max-width': 8,
        'text-padding': 3,
        'symbol-sort-key': ['coalesce', ['get', 'rank'], 10],
      },
      paint: {
        'text-color': pal.parkLabel,
        'text-halo-color': pal.halo,
        'text-halo-width': pal.haloWidth,
        'text-halo-blur': 0.5,
      },
    },
  ]
}

const DROP_IDS = new Set([
  'poi_r1', 'poi_r7', 'poi_r20',
  'highway-shield-us-interstate', 'road_shield_us',
])

export function buildPulsoSportStyle(
  base: StyleBase,
  dark: boolean,
  opts: { tileTemplate?: string | null } = {},
): StyleBase {
  const pal = dark ? DARK : LIGHT
  const style = JSON.parse(JSON.stringify(base)) as StyleBase
  style.name = dark ? 'PULSO Deportivo oscuro ciruela' : 'PULSO Deportivo claro'
  style.metadata = {
    'pulso:style-version': PULSO_STYLE_VERSION,
    'pulso:base': 'OpenFreeMap Liberty vendorizado 2026-12-29 (ver src/lib/map/NOTICE.md)',
  }
  style.sprite = OPENFREEMAP_SPRITE_URL
  style.glyphs = OPENFREEMAP_GLYPHS_URL
  if (style.sources.openmaptiles) {
    // Con plantilla fechada guardada (precarga idle) el mapa pide
    // tiles desde el primer instante, sin esperar el TileJSON en
    // serie; maxzoom 14 es el de la fuente (sobrezoom hasta 19).
    // Sin plantilla válida, TileJSON como siempre.
    style.sources.openmaptiles = isValidTileTemplate(opts.tileTemplate)
      ? {
          type: 'vector',
          tiles: [opts.tileTemplate],
          minzoom: 0,
          maxzoom: 14,
          attribution: OPENFREEMAP_ATTRIBUTION,
        }
      : {
          type: 'vector',
          url: OPENFREEMAP_TILEJSON_URL,
          attribution: OPENFREEMAP_ATTRIBUTION,
        }
  }
  if (style.sources.ne2_shaded) {
    if (dark) {
      // Oscuro: Natural Earth no aplica; sin fuente no se descarga
      // el raster ni aparece su atribución en el mapa.
      delete style.sources.ne2_shaded
    } else {
      style.sources.ne2_shaded = {
        ...style.sources.ne2_shaded,
        attribution: 'Natural Earth',
      }
    }
  }

  const out: StyleLayer[] = []
  for (const layer of style.layers) {
    if (DROP_IDS.has(layer.id)) continue
    if (dark && layer.id === 'natural_earth') continue
    const id = layer.id
    switch (id) {
      case 'background':
        layer.paint = { 'background-color': pal.background }
        break
      case 'natural_earth':
        // Solo claro, relieve apenas insinuado (spec §11.1); en
        // oscuro la capa y su fuente se retiran arriba.
        layer.maxzoom = 7
        layer.layout = {}
        layer.paint = {
          'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.18, 5.5, 0.18, 6.5, 0],
        }
        break
      case 'park':
        layer.paint = { 'fill-color': pal.park, 'fill-opacity': 0.85, 'fill-outline-color': pal.parkOutline }
        break
      case 'park_outline':
        layer.paint = {
          'line-color': pal.parkOutline,
          'line-width': widthExpr([[12, 0.6], [15, 1], [17, 1.2]]),
          'line-opacity': 0.8,
        }
        break
      case 'landuse_residential':
        layer.paint = { 'fill-color': pal.urban, 'fill-opacity': 0.9 }
        break
      case 'landcover_wood':
        layer.paint = { 'fill-color': pal.wood, 'fill-opacity': 0.85 }
        break
      case 'landcover_grass':
        layer.paint = { 'fill-color': pal.grass, 'fill-opacity': 0.8 }
        break
      case 'landcover_ice':
        layer.paint = { 'fill-color': pal.ice, 'fill-opacity': 0.9 }
        break
      case 'landcover_wetland':
        layer.paint = { 'fill-color': pal.wetland, 'fill-opacity': 0.85 }
        break
      case 'landuse_pitch':
        layer.paint = { 'fill-color': pal.pitch, 'fill-outline-color': pal.pitchOutline }
        break
      case 'landuse_track':
        layer.paint = { 'fill-color': pal.track, 'fill-outline-color': pal.trackOutline }
        break
      case 'landuse_cemetery':
        layer.paint = { 'fill-color': pal.cemetery, 'fill-opacity': 0.9 }
        break
      case 'landuse_hospital':
        layer.paint = { 'fill-color': pal.hospital, 'fill-opacity': 0.9 }
        break
      case 'landuse_school':
        layer.paint = { 'fill-color': pal.school, 'fill-opacity': 0.9 }
        break
      case 'landcover_sand':
        layer.paint = { 'fill-color': pal.sand, 'fill-opacity': 0.95 }
        break
      case 'waterway_tunnel':
      case 'waterway_river':
      case 'waterway_other':
        layer.paint = {
          'line-color': pal.waterway,
          'line-width': widthExpr([[10, 0.8], [14, 1.6], [17, 2.4]]),
          'line-opacity': id === 'waterway_tunnel' ? 0.55 : 0.9,
          ...(id === 'waterway_tunnel' ? { 'line-dasharray': [2, 1.5] } : {}),
        }
        break
      case 'water':
        // Agua Caribe con borde de costa (spec §11.1); zoom bajo más
        // profundo sin degradado falso.
        layer.paint = {
          'fill-color': ['interpolate', ['linear'], ['zoom'], 0, pal.waterDeep, 9, pal.water],
          'fill-outline-color': pal.coast,
        }
        break
      case 'aeroway_fill':
        layer.paint = { 'fill-color': pal.aeroway, 'fill-opacity': 0.95 }
        break
      case 'aeroway_runway':
      case 'aeroway_taxiway':
        layer.paint = {
          'line-color': pal.runway,
          'line-width': widthExpr([[11, id === 'aeroway_runway' ? 3 : 1.5], [14, id === 'aeroway_runway' ? 8 : 3], [17, id === 'aeroway_runway' ? 14 : 5]]),
        }
        break
      case 'road_area_pattern':
        layer.paint = { 'fill-color': pal.roads.minor.fill, 'fill-opacity': 0.55 }
        break
      case 'road_one_way_arrow':
      case 'road_one_way_arrow_opposite':
        // Capa propia: la flecha del sprite no es SDF y no se puede
        // teñir al color §11; un chevron de texto sí. Sigue el
        // sentido de la vía (keep-upright apagado) y la contraria
        // gira 180°. Glifo latino de Noto Sans, sin sprite nuevo.
        layer.minzoom = 16.5
        layer.layout = {
          'symbol-placement': 'line',
          'symbol-spacing': 140,
          'text-field': '›',
          'text-font': ['Noto Sans Bold'],
          'text-size': 17,
          'text-rotation-alignment': 'map',
          'text-keep-upright': false,
          'text-allow-overlap': false,
          'text-padding': 2,
          ...(id === 'road_one_way_arrow_opposite' ? { 'text-rotate': 180 } : {}),
        }
        layer.paint = {
          'text-color': pal.oneway,
          'text-opacity': pal.onewayOpacity,
          'text-halo-color': pal.halo,
          'text-halo-width': 0.8,
          'text-halo-blur': 0.5,
        }
        break
      case 'building':
        // 2D hasta z19 con pitch 0; MapView lo apaga al inclinar.
        layer.minzoom = 13
        delete layer.maxzoom
        layer.paint = {
          'fill-color': pal.building,
          'fill-outline-color': pal.buildingOutline,
          'fill-opacity': 0.92,
        }
        break
      case 'building-3d':
        // Extrusión solo con pitch > 0: nace apagada y MapView la
        // enciende al inclinar (spec §11.3). Desde z13, igual que el
        // relleno 2D: inclinado a z13 los edificios no desaparecen.
        layer.minzoom = 13
        layer.layout = { visibility: 'none' }
        layer.paint = {
          'fill-extrusion-base': ['get', 'render_min_height'],
          'fill-extrusion-height': ['get', 'render_height'],
          'fill-extrusion-color': [
            'interpolate', ['linear'], ['get', 'render_height'],
            0, pal.building3dLow, 15, pal.building3dMid, 40, pal.building3dHigh,
          ],
          'fill-extrusion-opacity': pal.building3dOpacity,
          'fill-extrusion-vertical-gradient': true,
        }
        break
      case 'boundary_3':
      case 'boundary_2':
      case 'boundary_disputed':
        layer.maxzoom = 13
        layer.layout = { 'line-join': 'round', 'line-cap': 'round' }
        layer.paint = {
          'line-color': pal.boundary,
          'line-width': widthExpr([[3, 0.8], [8, 1.2], [12, 1.8]]),
          'line-dasharray': [2.4, 1.8],
          'line-opacity': 0.85,
        }
        break
      case 'waterway_line_label':
        setLabel(layer, pal, {
          size: sizeExpr([[10, 11], [14, 11.5]]),
          font: 'Noto Sans Italic', color: pal.waterLabel, haloWidth: 1,
          spacing: 220, letterSpacing: 0.12, maxWidth: 8,
        })
        layer.layout = { ...layer.layout, 'symbol-placement': 'line' }
        break
      case 'water_name_point_label':
      case 'water_name_line_label':
        setLabel(layer, pal, {
          size: sizeExpr([[0, 10], [8, 12], [12, 13.5], [16, 14]]),
          font: 'Noto Sans Italic', color: pal.waterLabel, haloWidth: 1,
          letterSpacing: 0.15, maxWidth: 6, padding: 3,
        })
        if (id === 'water_name_line_label') {
          layer.layout = { ...layer.layout, 'symbol-placement': 'line', 'symbol-spacing': 300 }
        }
        break
      case 'poi_transit':
        layer.minzoom = 16
        layer.layout = {
          'icon-image': iconExpr(),
          'icon-size': 0.9,
          'icon-optional': true,
          'symbol-sort-key': ['get', 'rank'],
          'text-field': nameEsExpr(),
          'text-font': ['Noto Sans Regular'],
          'text-size': 11.5,
          'text-anchor': 'left',
          'text-offset': [0.9, 0],
          'text-max-width': 8,
          'text-padding': 2,
          'text-optional': true,
        }
        layer.paint = {
          'text-color': pal.labelSecondary,
          'text-halo-color': pal.halo,
          'text-halo-width': pal.haloWidth,
          'text-halo-blur': 0.5,
        }
        break
      case 'highway-name-major':
        layer.minzoom = 12.2
        layer.filter = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], true, false]
        setLabel(layer, pal, {
          size: sizeExpr([[12.2, 11], [14, 12.5], [17, 12.5]]),
          color: pal.label, spacing: 250, padding: 4,
        })
        layer.layout = { ...layer.layout, 'symbol-placement': 'line', 'text-rotation-alignment': 'map' }
        break
      case 'highway-name-minor':
        // Locales desde z15.5: en Sesiones z15 solo avenidas (spec §11.4).
        layer.minzoom = 15.5
        setLabel(layer, pal, {
          size: 11.5, color: pal.labelSecondary, spacing: 180, padding: 3,
        })
        layer.layout = { ...layer.layout, 'symbol-placement': 'line', 'text-rotation-alignment': 'map' }
        break
      case 'highway-name-path':
        layer.minzoom = 15.5
        setLabel(layer, pal, {
          size: 11, color: pal.pathLabel, spacing: 200, padding: 3,
        })
        layer.layout = { ...layer.layout, 'symbol-placement': 'line', 'text-rotation-alignment': 'map' }
        break
      case 'highway-shield-non-us':
        // Solo ref real, sin escudos tipo EE. UU.; pastilla del sprite.
        layer.minzoom = 9
        layer.layout = {
          ...(layer.layout ?? {}),
          'text-font': ['Noto Sans Regular'],
          'text-size': 10,
          'symbol-spacing': 220,
        }
        layer.paint = {
          'text-color': pal.label,
          'text-halo-color': pal.halo,
          'text-halo-width': 1,
          'text-halo-blur': 0.5,
        }
        break
      case 'airport':
        setLabel(layer, pal, {
          size: 11.5, color: pal.labelSecondary, maxWidth: 8, padding: 2,
        })
        layer.layout = {
          ...layer.layout,
          'icon-image': 'airport_11',
          'icon-size': 1,
          'icon-optional': true,
          'text-anchor': 'top',
          'text-offset': [0, 0.6],
          'text-optional': true,
        }
        break
      // Lugares con techo de zoom y jerarquía cerrada: a zoom de
      // entrenar (z15–16) mandan calles/POI, no el nombre de la
      // ciudad en 17 px. La ciudad dura más (maxzoom 15), luego
      // barrio/isla (label_other, 14.5), pueblo (14) y aldea (13.5);
      // dentro de cada capa gana el rank menor. El orden de capas
      // (other < village < town < city < capital) da la colisión.
      case 'label_city':
      case 'label_city_capital':
        layer.maxzoom = 15
        setLabel(layer, pal, {
          size: [
            'interpolate', ['linear'], ['zoom'],
            4, 11, 7, 13,
            10, ['case', ['<=', ['get', 'rank'], 5], 15, 13.5],
            12, ['case', ['<=', ['get', 'rank'], 5], 17, 15],
            14, ['case', ['<=', ['get', 'rank'], 5], 17, 15],
          ],
          font: 'Noto Sans Bold', color: pal.label, maxWidth: 8, padding: 4,
        })
        layer.layout = {
          ...layer.layout, 'icon-image': '', 'text-anchor': 'center',
          'symbol-sort-key': ['get', 'rank'],
        }
        break
      case 'label_town':
        layer.maxzoom = 14
        setLabel(layer, pal, {
          size: sizeExpr([[7, 11], [10, 12], [12, 13], [14, 13]]),
          color: pal.label, maxWidth: 8, padding: 3,
        })
        layer.layout = {
          ...layer.layout, 'icon-image': '', 'text-anchor': 'center',
          'symbol-sort-key': ['get', 'rank'],
        }
        break
      case 'label_village':
        layer.maxzoom = 13.5
        setLabel(layer, pal, {
          size: sizeExpr([[9, 11], [12, 12], [13.5, 12]]),
          color: pal.label, maxWidth: 8, padding: 2,
        })
        layer.layout = {
          ...layer.layout, 'icon-image': '', 'text-anchor': 'center',
          'symbol-sort-key': ['get', 'rank'],
        }
        break
      case 'label_other':
        layer.maxzoom = 14.5
        setLabel(layer, pal, {
          size: sizeExpr([[8, 10.5], [11, 11.5], [14, 11.5]]),
          color: pal.labelSecondary, maxWidth: 8, padding: 2,
          letterSpacing: 0, transform: 'none',
        })
        layer.layout = {
          ...layer.layout, 'icon-image': '', 'text-anchor': 'center',
          'symbol-sort-key': ['get', 'rank'],
        }
        break
      case 'label_state':
        setLabel(layer, pal, {
          size: sizeExpr([[5, 10], [8, 11.5]]),
          color: pal.labelSecondary, letterSpacing: 0.2, transform: 'uppercase', maxWidth: 10,
        })
        break
      case 'label_country_3':
      case 'label_country_2':
      case 'label_country_1':
        setLabel(layer, pal, {
          size: sizeExpr([[2, 10], [5, 12], [9, 13]]),
          color: pal.label, letterSpacing: 0.18, transform: 'uppercase', maxWidth: 10,
        })
        break
      default:
        if (layer.type === 'line' && layer['source-layer'] === 'transportation') {
          applyRoad(layer, pal)
        }
        break
    }
    out.push(layer)
    if (id === 'landuse_track') {
      // Borde de cancha/pista 1 px desde z15 (fill-outline no da ancho).
      out.push(
        {
          id: 'pulso-pitch-outline', type: 'line', source: 'openmaptiles',
          'source-layer': 'landuse', minzoom: 15,
          filter: ['==', ['get', 'class'], 'pitch'],
          paint: { 'line-color': pal.pitchOutline, 'line-width': 1 },
        },
        {
          id: 'pulso-track-outline', type: 'line', source: 'openmaptiles',
          'source-layer': 'landuse', minzoom: 15,
          filter: ['==', ['get', 'class'], 'track'],
          paint: { 'line-color': pal.trackOutline, 'line-width': 1 },
        },
      )
    }
  }

  // Orden cerrado (spec §11.4): base < agua/parques < edificios 2D <
  // calles < senderos < etiquetas de calle < ruta/guía (capas propias,
  // insertadas por MapView antes de pulso-poi-commerce) < POI
  // deporte/lugar < marcadores (DOM). La extrusión 3D queda sobre las
  // calles para que el volumen se lea al inclinar.
  const building = out.find((l) => l.id === 'building')
  const rest = out.filter((l) => l.id !== 'building')
  const firstRoad = rest.findIndex(
    (l) => l.type === 'line' && l['source-layer'] === 'transportation',
  )
  const withBuilding = building
    ? [...rest.slice(0, firstRoad), building, ...rest.slice(firstRoad)]
    : rest

  const symbolOrder = [
    'waterway_line_label', 'water_name_point_label', 'water_name_line_label',
    'highway-name-path', 'highway-name-minor', 'highway-name-major',
    'highway-shield-non-us',
    // ← MapView inserta ruta/guía/dibujo justo antes de pulso-poi-commerce
    'poi_transit',
    'airport',
    'label_other', 'label_village', 'label_town', 'label_state',
    'label_city', 'label_city_capital',
    'label_country_3', 'label_country_2', 'label_country_1',
  ]
  const symbols = new Map<string, StyleLayer>()
  const nonSymbols: StyleLayer[] = []
  for (const layer of withBuilding) {
    if (symbolOrder.includes(layer.id)) symbols.set(layer.id, layer)
    else nonSymbols.push(layer)
  }
  const orderedSymbols: StyleLayer[] = []
  for (const id of symbolOrder) {
    const layer = symbols.get(id)
    if (layer) orderedSymbols.push(layer)
    // POI PULSO tras el tránsito: deporte/lugar ganan la colisión.
    if (id === 'poi_transit') orderedSymbols.push(...poiLayers(pal))
  }
  style.layers = [...nonSymbols, ...orderedSymbols]
  return style
}
