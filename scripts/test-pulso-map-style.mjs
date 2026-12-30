// Prueba ejecutable del estilo PULSO sin Mapbox (spec §11).
// Uso: node scripts/test-pulso-map-style.mjs  (o npm run test:map-style)
// Valida la base vendorizada y las variantes claro/oscuro generadas:
// ids únicos, fuentes, cero referencias al proveedor eliminado,
// atribución, paleta/anchos §11, etiquetas name:es, POI por zoom,
// edificios 2D/3D y orden de capas. Sin red.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildPulsoSportStyle,
  isValidTileTemplate,
  nameEsExpr,
  routeColors,
  ROUTE_CASING_WIDTH,
  ROUTE_WIDTH,
  GUIDE_CASING_WIDTH,
  GUIDE_WIDTH,
} from '../src/lib/map/pulsoMapStyle.ts'
import {
  parseStoredTileTemplate,
  retryFitsDeadline,
  tileXY,
  warmupTileUrls,
  watchdogAction,
  STYLE_LOAD_MAX_MS,
  STYLE_LOAD_TIMEOUT_MS,
  TILE_TEMPLATE_MAX_AGE_MS,
} from '../src/lib/map/mapLoad.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const base = JSON.parse(readFileSync(join(root, 'src/lib/map/pulsoLibertyBase.json'), 'utf8'))

let failures = 0
function check(cond, msg) {
  if (!cond) {
    failures += 1
    console.error('FALLA:', msg)
  }
}
function layer(style, id) {
  return style.layers.find((l) => l.id === id)
}
function widthAt(layerObj, zoom) {
  const expr = layerObj.paint['line-width']
  const stops = []
  for (let i = 3; i < expr.length; i += 2) stops.push([expr[i], expr[i + 1]])
  const exact = stops.find(([z]) => z === zoom)
  return exact ? exact[1] : null
}

// Iconos del sprite ofm_f384 capturado el 2026-12-29 (subset usado).
const SPRITE_ICONS = new Set([
  'airport_11', 'alcohol_shop_11', 'american_football_11', 'aquarium_11',
  'arrow', 'attraction_11', 'bakery_11', 'bank_11', 'bar_11', 'baseball_11',
  'basketball_11', 'beer_11', 'bicycle_11', 'bus_11', 'butcher_11',
  'cafe_11', 'campsite_11', 'cinema_11', 'clothing_store_11', 'college_11',
  'embassy_11', 'fast_food_11', 'ferry_11', 'fire_station_11', 'florist',
  'fuel_11', 'furniture', 'golf_11', 'grocery_11', 'harbor_11', 'heart_11',
  'hospital_11', 'ice_cream_11', 'library_11', 'lodging_11', 'marker_11',
  'monument_11', 'museum_11', 'park_11', 'parking_11', 'pharmacy_11',
  'picnic_site_11', 'pitch_11', 'place_of_worship_11', 'police_11',
  'post_11', 'railway_11', 'restaurant_11', 'road_1', 'road_2', 'road_3',
  'road_4', 'road_5', 'road_6', 'school_11', 'shop_11', 'soccer_11',
  'stadium_11', 'swimming_11', 'tennis_11', 'theatre_11', 'town_hall_11',
  'water_11', 'zoo_11',
])

for (const dark of [false, true]) {
  const tag = dark ? 'oscuro' : 'claro'
  const style = buildPulsoSportStyle(base, dark)
  const json = JSON.stringify(style)

  check(style.version === 8, `${tag}: version 8`)
  check(!/mapbox/i.test(json), `${tag}: cero referencias Mapbox en el estilo generado`)
  check(style.sources.openmaptiles.url === 'https://tiles.openfreemap.org/planet', `${tag}: TileJSON OpenFreeMap`)
  check(style.sources.openmaptiles.attribution.includes('OpenFreeMap'), `${tag}: atribución OpenFreeMap`)
  check(style.sources.openmaptiles.attribution.includes('OpenMapTiles'), `${tag}: atribución OpenMapTiles`)
  check(style.sources.openmaptiles.attribution.includes('OpenStreetMap'), `${tag}: atribución OpenStreetMap`)
  check(style.sprite.includes('tiles.openfreemap.org/sprites/ofm_f384'), `${tag}: sprite OpenFreeMap`)
  check(style.glyphs.includes('tiles.openfreemap.org/fonts/'), `${tag}: glifos OpenFreeMap`)

  const ids = style.layers.map((l) => l.id)
  check(new Set(ids).size === ids.length, `${tag}: ids únicos`)
  for (const l of style.layers) {
    if (l.source) check(Boolean(style.sources[l.source]), `${tag}: fuente existe para ${l.id}`)
    if (l.minzoom !== undefined && l.maxzoom !== undefined) {
      check(l.minzoom < l.maxzoom, `${tag}: minzoom<maxzoom en ${l.id}`)
    }
  }
  for (const gone of ['poi_r1', 'poi_r7', 'poi_r20', 'highway-shield-us-interstate', 'road_shield_us']) {
    check(!layer(style, gone), `${tag}: ${gone} sustituida/eliminada`)
  }

  // Paleta §11.1
  check(layer(style, 'background').paint['background-color'] === (dark ? '#1E141D' : '#FFF9F0'), `${tag}: fondo`)
  const water = layer(style, 'water').paint
  check(JSON.stringify(water['fill-color']).includes(dark ? '#123C42' : '#63C2BE'), `${tag}: agua`)
  check(water['fill-outline-color'] === (dark ? '#2A6B6B' : '#3E9A96'), `${tag}: borde costa`)
  check(layer(style, 'park').paint['fill-color'] === (dark ? '#23402F' : '#B9DFA9'), `${tag}: parque`)
  check(layer(style, 'road_trunk_primary').paint['line-color'] === (dark ? '#7A4A4A' : '#F3B27E'), `${tag}: avenida`)
  check(layer(style, 'road_trunk_primary_casing').paint['line-color'] === (dark ? '#120B12' : '#D98E5F'), `${tag}: casing avenida`)
  check(layer(style, 'road_secondary_tertiary').paint['line-color'] === (dark ? '#5F3D42' : '#F6CFA3'), `${tag}: secundaria`)
  check(layer(style, 'road_minor').paint['line-color'] === (dark ? '#3A2A38' : '#FFFFFF'), `${tag}: local`)
  check(layer(style, 'road_minor_casing').paint['line-color'] === (dark ? '#4A3547' : '#D8BFA6'), `${tag}: casing local`)
  check(layer(style, 'road_path_pedestrian').paint['line-color'] === (dark ? '#9AD6C0' : '#4E937A'), `${tag}: sendero menta`)
  check(Array.isArray(layer(style, 'road_path_pedestrian').paint['line-dasharray']), `${tag}: sendero punteado`)
  if (dark) {
    check(!layer(style, 'natural_earth'), 'oscuro: natural_earth fuera (sin capa)')
    check(!style.sources.ne2_shaded, 'oscuro: natural_earth fuera (sin fuente ni atribución)')
  } else {
    check(Boolean(layer(style, 'natural_earth')), 'claro: natural_earth tenue presente')
    check(style.sources.ne2_shaded.attribution === 'Natural Earth', 'claro: atribución Natural Earth')
    check(JSON.stringify(layer(style, 'natural_earth').paint['raster-opacity']).includes('0.18'), 'claro: natural_earth opacidad ≤0.18')
  }

  // Anchos §11.2 (casing/relleno)
  const widths = [
    ['road_motorway_casing', 'road_motorway', 12, 5, 3.5], ['road_motorway_casing', 'road_motorway', 16, 13, 10],
    ['road_trunk_primary_casing', 'road_trunk_primary', 15, 9, 6.5], ['road_trunk_primary_casing', 'road_trunk_primary', 16, 11, 8],
    ['road_secondary_tertiary_casing', 'road_secondary_tertiary', 16, 9, 6.5],
    ['road_minor_casing', 'road_minor', 15, 5.5, 4], ['road_minor_casing', 'road_minor', 16, 7, 5],
    ['road_service_track_casing', 'road_service_track', 16, 5, 3.5],
  ]
  for (const [casingId, fillId, z, cw, fw] of widths) {
    check(widthAt(layer(style, casingId), z) === cw, `${tag}: ancho casing ${casingId} z${z}=${cw}`)
    check(widthAt(layer(style, fillId), z) === fw, `${tag}: ancho relleno ${fillId} z${z}=${fw}`)
  }
  check(widthAt(layer(style, 'road_path_pedestrian'), 16) === 2.5, `${tag}: sendero z16=2.5`)
  check(layer(style, 'road_path_pedestrian').minzoom === 13.5, `${tag}: sendero minzoom 13.5`)
  check(layer(style, 'road_minor').minzoom === 12, `${tag}: local minzoom 12`)
  check(layer(style, 'road_service_track').minzoom === 14, `${tag}: servicio minzoom 14`)
  check(layer(style, 'road_one_way_arrow').minzoom === 16.5, `${tag}: flechas desde 16.5`)
  for (const arrowId of ['road_one_way_arrow', 'road_one_way_arrow_opposite']) {
    const arrow = layer(style, arrowId)
    check(arrow.layout['text-field'] === '›' && !arrow.layout['icon-image'], `${tag}: ${arrowId} capa propia (chevron, sin sprite sin teñir)`)
    check(arrow.paint['text-color'] === (dark ? '#CBB8C6' : '#8A6D5A'), `${tag}: ${arrowId} color §11`)
    check(arrow.paint['text-opacity'] === 0.55, `${tag}: ${arrowId} opacidad 55%`)
    check(arrow.layout['text-keep-upright'] === false, `${tag}: ${arrowId} sigue el sentido de la vía`)
  }
  check(layer(style, 'road_one_way_arrow_opposite').layout['text-rotate'] === 180, `${tag}: flecha contraria gira 180°`)

  // Edificios §11.3
  const building = layer(style, 'building')
  check(building.minzoom === 13 && building.maxzoom === undefined, `${tag}: edificio 2D z13 sin tope (hasta 19)`)
  const b3d = layer(style, 'building-3d')
  check(b3d.layout.visibility === 'none', `${tag}: extrusión nace apagada (solo pitch>0)`)
  check(b3d.minzoom === 13, `${tag}: extrusión desde z13 (inclinado no desaparece)`)
  check(b3d.paint['fill-extrusion-opacity'] === (dark ? 0.78 : 0.72), `${tag}: opacidad extrusión`)
  check(JSON.stringify(b3d.paint['fill-extrusion-color']).includes('render_height'), `${tag}: color por altura`)

  // Etiquetas name:es en lista blanca; escudos intactos con ref
  const nameEs = JSON.stringify(nameEsExpr())
  for (const id of [
    'label_city', 'label_town', 'label_village', 'label_other', 'label_state',
    'highway-name-major', 'highway-name-minor', 'highway-name-path',
    'water_name_point_label', 'waterway_line_label', 'airport', 'poi_transit',
    'pulso-poi-sport', 'pulso-poi-outdoor', 'pulso-poi-orient', 'pulso-poi-commerce',
    'pulso-park-label',
  ]) {
    check(JSON.stringify(layer(style, id).layout['text-field']) === nameEs, `${tag}: name:es en ${id}`)
  }
  const shield = layer(style, 'highway-shield-non-us')
  check(!JSON.stringify(shield.layout['text-field']).includes('name:es'), `${tag}: escudo sin name:es`)
  check(JSON.stringify(shield.layout['text-field']).includes('ref'), `${tag}: escudo con ref`)
  check(layer(style, 'highway-name-major').minzoom === 12.2, `${tag}: avenidas nombre z12.2`)
  check(layer(style, 'highway-name-minor').minzoom === 15.5, `${tag}: locales nombre z15.5`)
  check(layer(style, 'highway-name-major').layout['symbol-spacing'] === 250, `${tag}: spacing avenidas 250`)
  check(layer(style, 'highway-name-minor').layout['symbol-spacing'] === 180, `${tag}: spacing locales 180`)
  check(layer(style, 'label_city').paint['text-halo-width'] === (dark ? 1.6 : 1.4), `${tag}: halo etiquetas`)
  check(layer(style, 'water_name_point_label').layout['text-font'][0] === 'Noto Sans Italic', `${tag}: agua itálica real`)

  // POI §11.4: deporte 14.5/15, exterior 15, orientación 16, comercio 17
  check(layer(style, 'pulso-poi-sport-icon').minzoom === 14.5, `${tag}: deporte icono z14.5`)
  check(layer(style, 'pulso-poi-sport').minzoom === 15, `${tag}: deporte etiqueta z15`)
  check(layer(style, 'pulso-poi-outdoor').minzoom === 15, `${tag}: exterior z15`)
  check(layer(style, 'pulso-poi-orient').minzoom === 16, `${tag}: orientación z16`)
  check(layer(style, 'pulso-poi-commerce').minzoom === 17, `${tag}: comercio z17 (cero a z16)`)
  check(layer(style, 'pulso-park-label').minzoom === 15, `${tag}: parque/playa nombre z15`)
  // Círculos deportivos nunca vacíos: mismo filtro círculo/icono en
  // cada banda, icono que no cede a la colisión y etiqueta fuera
  // del círculo (offset 1.2em > radio).
  const sportBg = layer(style, 'pulso-poi-sport-bg')
  const sportIcon = layer(style, 'pulso-poi-sport-icon')
  const sport = layer(style, 'pulso-poi-sport')
  check(JSON.stringify(sportBg.filter) === JSON.stringify(sportIcon.filter), `${tag}: círculo e icono deporte mismo filtro z14.5`)
  check(JSON.stringify(sportBg.filter) === JSON.stringify(sport.filter), `${tag}: círculo y etiqueta deporte mismo filtro z15`)
  check(
    JSON.stringify(layer(style, 'pulso-poi-sport-bg-z17').filter) ===
      JSON.stringify(layer(style, 'pulso-poi-sport-z17').filter),
    `${tag}: círculo y deporte mismo filtro z17`,
  )
  for (const id of ['pulso-poi-sport-icon', 'pulso-poi-sport', 'pulso-poi-sport-z17']) {
    check(layer(style, id).layout['icon-allow-overlap'] === true, `${tag}: ${id} icono nunca cede (círculo no vacío)`)
    check(layer(style, id).layout['text-optional'] === true || id === 'pulso-poi-sport-icon', `${tag}: ${id} texto sí cede a colisión`)
  }
  check(sport.layout['text-offset'][1] === 1.2, `${tag}: etiqueta deporte fuera del círculo (offset 1.2)`)
  check(JSON.stringify(sportBg.paint['circle-radius']).includes('9.5'), `${tag}: círculo deporte radio 9.5–11`)
  // Sin doble parque/playa: el POI exterior no repite lo que nombra
  // pulso-park-label, y comercio tampoco lo recoge a z17.
  const outdoorFilter = JSON.stringify(layer(style, 'pulso-poi-outdoor').filter)
  const commerceFilter = JSON.stringify(layer(style, 'pulso-poi-commerce').filter)
  check(!outdoorFilter.includes('"park"') && !outdoorFilter.includes('"beach"'), `${tag}: exterior sin parque/playa duplicados`)
  check(commerceFilter.includes('"park"') && commerceFilter.includes('"beach"'), `${tag}: comercio excluye parque/playa`)
  check(JSON.stringify(layer(style, 'pulso-park-label').filter).includes('name:es'), `${tag}: parque/playa acepta name:es`)
  // Límites solo z<13, también el de país.
  for (const id of ['boundary_2', 'boundary_3', 'boundary_disputed']) {
    check(layer(style, id).maxzoom === 13, `${tag}: ${id} maxzoom 13`)
  }
  // Lugares: techo de zoom y jerarquía (ciudad dura más que pueblo).
  check(layer(style, 'label_city').maxzoom === 15, `${tag}: label_city maxzoom 15`)
  check(layer(style, 'label_city_capital').maxzoom === 15, `${tag}: label_city_capital maxzoom 15`)
  check(layer(style, 'label_town').maxzoom === 14, `${tag}: label_town maxzoom 14`)
  check(layer(style, 'label_village').maxzoom === 13.5, `${tag}: label_village maxzoom 13.5`)
  check(layer(style, 'label_other').maxzoom === 14.5, `${tag}: label_other maxzoom 14.5`)
  check(layer(style, 'label_other').layout['text-transform'] === 'none', `${tag}: label_other sin mayúsculas forzadas`)
  for (const id of ['label_city', 'label_town', 'label_village', 'label_other']) {
    check(JSON.stringify(layer(style, id).layout['symbol-sort-key']) === JSON.stringify(['get', 'rank']), `${tag}: ${id} sort-key por rank`)
  }
  check(commerceFilter.includes('stadium') && commerceFilter.includes('harbor'), `${tag}: comercio excluye deporte/exterior`)

  // Iconos usados existen en el sprite capturado
  const iconNames = new Set()
  const walk = (v) => {
    if (typeof v === 'string' && /_11$/.test(v)) iconNames.add(v)
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(style.layers)
  for (const icon of iconNames) check(SPRITE_ICONS.has(icon), `${tag}: icono ${icon} en sprite ofm_f384`)

  // Orden §11.4: edificios2D < calles < etiquetas calle < POI < lugares
  const idx = (id) => ids.indexOf(id)
  check(idx('water') < idx('building'), `${tag}: agua < edificios`)
  check(idx('building') < idx('road_minor'), `${tag}: edificios 2D < calles`)
  check(idx('road_minor') < idx('highway-name-minor'), `${tag}: calles < etiquetas calle`)
  check(idx('highway-name-major') < idx('pulso-poi-commerce'), `${tag}: etiquetas calle < POI (ruta va entre)`)
  check(idx('pulso-poi-commerce') < idx('pulso-poi-orient'), `${tag}: comercio < orientación`)
  check(idx('pulso-poi-orient') < idx('pulso-poi-outdoor'), `${tag}: orientación < exterior`)
  check(idx('pulso-poi-outdoor') < idx('pulso-poi-sport'), `${tag}: exterior < deporte`)
  check(idx('pulso-poi-sport') < idx('label_city'), `${tag}: deporte < lugares`)
  check(idx('poi_transit') < idx('pulso-poi-commerce'), `${tag}: tránsito antes que POI (ruta se inserta antes de tránsito)`)
  check(idx('label_other') < idx('label_village'), `${tag}: jerarquía other < village`)
  check(idx('label_village') < idx('label_town'), `${tag}: jerarquía village < town`)
  check(idx('label_town') < idx('label_city'), `${tag}: jerarquía town < city`)
  check(idx('label_city') < idx('label_city_capital'), `${tag}: jerarquía city < capital`)
}

// Ruta/guía §11.1
check(ROUTE_CASING_WIDTH === 11 && ROUTE_WIDTH === 6, 'ruta 11/6')
check(GUIDE_CASING_WIDTH === 6 && GUIDE_WIDTH === 3.5, 'guía 6/3.5')
check(routeColors(false).line === '#E8437A' && routeColors(true).line === '#F06292', 'ruta rosa claro/oscuro')
check(routeColors(false).guide === '#8B5FC7' && routeColors(true).guide === '#C9A0E8', 'guía lila (sendero menta)')

// Regresiones de MapView/CSS (compuertas 2026-12-29): mapa oculto,
// auto-reintento por incidente, tránsito sobre ruta, swatch, pastilla
// satélite, atribución y paleta popup/marcador.
const mapView = readFileSync(join(root, 'src/components/MapView.tsx'), 'utf8')
const mapStyle = readFileSync(join(root, 'src/lib/mapStyle.ts'), 'utf8')
const indexCss = readFileSync(join(root, 'src/index.css'), 'utf8')
const cameraLines = mapView.split('\n').filter((l) => /\.(easeTo|fitBounds|zoomTo)\(/.test(l))
check(cameraLines.length > 0 && cameraLines.every((l) => l.includes('moveCamera')), 'oculto: todo easeTo/fitBounds/zoomTo pasa por moveCamera')
check(mapView.includes('pendingStyleRef.current = { next, opts }'), 'oculto: setStyle diferido (sin descargar tiles)')
check(mapView.includes('flushPendingMapWork()'), 'visible: se aplica estilo pendiente y se recentra')
check(mapView.includes('src.setData(routeGeo('), 'oculto: setData de ruta sí corre')
check(mapView.includes('let autoRetriedIncident = false'), 'auto-reintento por incidente (módulo, no por montaje)')
check(!mapView.includes('autoRetriedRef'), 'auto-reintento sin ref por montaje')
check((mapView.match(/autoRetriedIncident = false/g) ?? []).length >= 3, 'incidente se cierra: tile confirmado, manual y cambio de fondo')
check(mapView.includes("map.getLayer('poi_transit') ? 'poi_transit'"), 'ruta insertada antes de poi_transit (tránsito encima)')
check(mapView.includes('background: darkTheme'), 'swatch Deportivo refleja el tema')
check(mapView.includes("'Cargando satélite…'"), 'pastilla satélite dice satélite')
check(mapView.includes("'Sin satélite por ahora · Reintentar calles'"), 'watchdog satélite avisa con reintento')
check(mapView.includes("basemap === 'sport' && !darkTheme"), 'Natural Earth en hoja solo si aplica (claro)')
check(indexCss.includes('max-width: calc(100% - 132px)'), 'atribución acotada sin pisar Seguirme')
check(indexCss.includes('env(safe-area-inset-left'), 'atribución en zona segura izquierda')
check(indexCss.includes('.maplibregl-popup-content') && indexCss.includes('var(--pulso-surface'), 'popup con paleta PULSO')
for (const oldColor of ['#0A1B2E', '#E63946', '#14B8A6']) {
  check(!indexCss.includes(oldColor), `CSS sin color viejo ${oldColor}`)
}
check(mapView.includes('MARKER_COLOR_ALIASES'), 'marcadores genéricos traducidos a paleta PULSO')

// Regresión 1.0.37→1.0.38: sprite/glifos no son fatales y el vector
// reintenta recargando el estilo antes de caer a satélite.
check(mapStyle.includes('VECTOR_RETRY_DELAYS_MS'), 'faltan reintentos vectoriales')
check(mapView.includes('scheduleVectorRetry'), 'MapView no reintenta el vector')
check(mapView.includes('diff: false'), 'el reintento no fuerza recarga del estilo')
check(mapView.includes('sprites?'), 'MapView no clasifica errores de sprite como no fatales')
check(!mapView.includes('status !== undefined || /style|sprite|glyph'), 'vuelve el error fatal genérico de 1.0.37')

// Regresión 1.0.39 (mapa frío): watchdog progresivo, plantilla
// fechada inyectada, precarga de zona y telemetría acotada.
check(STYLE_LOAD_TIMEOUT_MS === 12000 && STYLE_LOAD_MAX_MS === 25000, 'watchdog 12 s / techo 25 s')
check(watchdogAction({ elapsedMs: 12000, progress: true, retriesLeft: 3 }) === 'extend', 'con avance a los 12 s se extiende, no se recarga')
check(watchdogAction({ elapsedMs: 12000, progress: false, retriesLeft: 3 }) === 'retry', 'sin avance a los 12 s se reintenta')
check(watchdogAction({ elapsedMs: 12000, progress: false, retriesLeft: 0 }) === 'satellite', 'sin avance ni reintentos va satélite')
check(watchdogAction({ elapsedMs: 25000, progress: true, retriesLeft: 3 }) === 'satellite', 'al techo de 25 s va satélite aunque haya avance')
check(retryFitsDeadline(20000, 4000) === true, 'reintento que cabe en el presupuesto')
check(retryFitsDeadline(22000, 4000) === false, 'reintento que pasa el techo no cabe')
check(mapView.includes('watchdogAction('), 'MapView usa la decisión progresiva')
check(mapView.includes('pauseIncidentClock()'), 'ocultar pausa el reloj del incidente')
check(mapView.includes('if (styleTimerRef.current !== null && !opts.force) return'), 'focus/pageshow no reinicia un watchdog armado')
check(mapView.includes("markProgress('style.load')"), 'style.load cuenta como avance')
check(mapView.includes("markProgress('sourcedata')"), 'sourcedata sin tile cuenta como avance')
check(mapView.includes("markProgress('error-sprite-glifos')"), 'error sprite/glifos cuenta como avance no fatal')
check(mapView.includes('plantilla-invalida'), '404/410 de plantilla invalida y recarga con TileJSON')
check(mapView.includes('recordMapDiag('), 'MapView registra telemetría del mapa')

const TEMPLATE = 'https://tiles.openfreemap.org/planet/20261227_080001_pt/{z}/{x}/{y}.pbf'
check(isValidTileTemplate(TEMPLATE), 'plantilla OpenFreeMap válida')
check(!isValidTileTemplate('https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'), 'plantilla sin fecha no vale (devuelve 0 bytes)')
check(!isValidTileTemplate('https://example.com/planet/20261227/{z}/{x}/{y}.pbf'), 'plantilla de otro origen no vale')
check(!isValidTileTemplate(null) && !isValidTileTemplate(42), 'plantilla no string no vale')
const now = 1_800_000_000_000
check(parseStoredTileTemplate(JSON.stringify({ template: TEMPLATE, savedAt: now - 1000 }), now) === TEMPLATE, 'plantilla guardada fresca se usa')
check(parseStoredTileTemplate(JSON.stringify({ template: TEMPLATE, savedAt: now - TILE_TEMPLATE_MAX_AGE_MS - 1 }), now) === null, 'plantilla vieja (>7 días) no se inyecta')
check(parseStoredTileTemplate('basura', now) === null, 'plantilla guardada corrupta no se inyecta')
check(parseStoredTileTemplate(null, now) === null, 'sin plantilla guardada manda TileJSON')

for (const dark of [false, true]) {
  const tag = dark ? 'oscuro' : 'claro'
  const withTemplate = buildPulsoSportStyle(base, dark, { tileTemplate: TEMPLATE })
  check(withTemplate.sources.openmaptiles.tiles?.[0] === TEMPLATE, `${tag}: plantilla inyectada como tiles:[...]`)
  check(!withTemplate.sources.openmaptiles.url, `${tag}: con plantilla no se espera el TileJSON`)
  check(withTemplate.sources.openmaptiles.maxzoom === 14, `${tag}: maxzoom 14 con plantilla (sobrezoom a 19)`)
  check(withTemplate.sources.openmaptiles.attribution.includes('OpenFreeMap'), `${tag}: atribución se conserva con plantilla`)
  const badTemplate = buildPulsoSportStyle(base, dark, { tileTemplate: 'https://example.com/{z}/{x}/{y}.pbf' })
  check(badTemplate.sources.openmaptiles.url === 'https://tiles.openfreemap.org/planet', `${tag}: plantilla inválida cae a TileJSON`)
  check(!badTemplate.sources.openmaptiles.tiles, `${tag}: plantilla inválida no se inyecta`)
}

// Rejilla de calentamiento: Isla Mujeres z14, 9 URLs únicas.
const isla = tileXY(21.235, -86.734, 14)
check(isla.x === 4244 && isla.y === 7202, `tile z14 Isla Mujeres 4244/7202 (dio ${isla.x}/${isla.y})`)
const warmUrls = warmupTileUrls(TEMPLATE, { lat: 21.235, lng: -86.734 })
check(warmUrls.length === 9 && new Set(warmUrls).size === 9, 'rejilla z14 3×3 = 9 URLs únicas')
check(warmUrls.every((u) => u.includes('/14/') && u.endsWith('.pbf')), 'rejilla solo z14 .pbf')
check(warmUrls.some((u) => u.includes('/14/4244/7202.pbf')), 'rejilla incluye el tile central de la zona')
check(warmupTileUrls('https://example.com/{z}/{x}/{y}.pbf', { lat: 21.235, lng: -86.734 }).length === 0, 'sin plantilla válida no se calienta nada')

const mapLoad = readFileSync(join(root, 'src/lib/map/mapLoad.ts'), 'utf8')
const appTsx = readFileSync(join(root, 'src/App.tsx'), 'utf8')
const adminPanel = readFileSync(join(root, 'src/components/AdminPanel.tsx'), 'utf8')
check(mapLoad.includes('requestIdleCallback'), 'precarga en idle, sin competir con el arranque')
check(mapLoad.includes('MAP_DIAG_MAX = 40'), 'telemetría acotada a 40 eventos')
check(!/mapbox/i.test(mapLoad), 'mapLoad sin Mapbox')
check(appTsx.includes('scheduleMapWarmup(zoneCenter('), 'App programa la precarga con el centro de zona')
check(adminPanel.includes('Diagnóstico del mapa'), 'Administración muestra el diagnóstico del mapa')
check(!mapLoad.includes('getCurrentPosition'), 'precarga no pide ubicación nueva')



// Regresión 1.0.40: restaurar el camino que funcionaba. La creación
// no depende de visibilidad; Liberty URL directo + paint tras
// style.load; diagnóstico prueba que el mapa existe.
check(!mapView.includes('everVisible'), '1.0.40: creación sin compuerta everVisible')
check(mapView.includes('}, [mapKey])'), '1.0.40: efecto de creación al montar/mapKey')
check(mapView.includes('createMap(true)'), '1.0.40: fallback forzado si contenedor 0')
check(mapView.includes('fallback-1s'), '1.0.40: fallback registrado en diagnóstico')
check(mapStyle.includes("LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'"), '1.0.40: Liberty URL directo')
check(mapStyle.includes('GENERATED_PULSO_STYLE_ENABLED = false'), '1.0.40: estilo generado tras bandera apagada')
check(mapStyle.includes('if (!GENERATED_PULSO_STYLE_ENABLED) return LIBERTY_STYLE_URL'), '1.0.40: vector usa Liberty URL, plantilla no bloquea')
check(mapStyle.includes('export function applyPulsoPaint'), '1.0.40: applyPulsoPaint recuperado')
check(mapView.includes("map.on('style.load'") && mapView.includes('applyPulsoPaint(map, isDarkMap())'), '1.0.40: paint tras style.load')
for (const kind of ['mapa-creado', 'constructor-error', 'visibilidad', 'setstyle-aplicado', 'setstyle-pendiente', 'webglcontextlost', 'webglcontextrestored', 'styledata', 'style-load', 'primer-tile']) {
  check(mapView.includes(`'${kind}'`), `1.0.40: diagnóstico ${kind}`)
}
check(mapView.includes('requestAnimationFrame'), '1.0.40: pendiente se aplica en primer frame visible')
check(adminPanel.includes('mapa creado, visibilidad'), '1.0.40: Administración describe diagnóstico completo')
check(mapStyle.includes('highway|settlement'), '1.0.40: nombres highway recoloreados en oscuro')
check(mapStyle.includes("layer.id === 'natural_earth'"), '1.0.40: relieve Natural Earth oculto en oscuro')
check(adminPanel.includes('slice(-20)'), '1.0.40: diagnóstico muestra 20 marcas')
if (failures > 0) {
  console.error(`\n${failures} comprobación(es) fallaron`)
  process.exit(1)
}
console.log('OK: estilo PULSO claro/oscuro válido + regresión 1.0.40 Liberty directo (cero Mapbox)')
