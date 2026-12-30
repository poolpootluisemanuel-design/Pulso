// Mapa deportivo de PULSO con MapLibre GL.
// - Fondo principal 1.0.40: Liberty URL directo (el respaldo que sí
//   cargaba antes de eliminar Mapbox) + applyPulsoPaint tras
//   style.load. Deportivo sigue el tema; «Oscuro ciruela» usa la
//   misma URL con paleta oscura. Estilo generado tras bandera
//   apagada hasta validar en A56. Sin token.
// - Carga no bloqueante: pastilla pequeña «Cargando calles…» abajo a
//   la izquierda que se apaga con el primer tile real (sourcedata con
//   tile); controles y atribución sólidos desde el inicio.
// - Watchdog progresivo (1.0.39): revisión a los 12 s; con avance
//   (style.load/sourcedata/errores no fatales) el intento se extiende
//   hasta ~25 s totales sin recargar ni descartar progreso. Sin
//   avance reintenta recargando el estilo dentro de ese presupuesto;
//   solo al agotarlo pasa a satélite
//   con aviso tocable «Sin calles por ahora · Reintentar calles». El
//   respaldo automático nunca se persiste en pulso_map_basemap. Sin
//   red no se cambia a satélite (también fallaría): fondo
//   marfil/ciruela, ruta y marcadores visibles, aviso offline honesto.
//   Al recuperar conexión reintenta una vez por incidente (no por
//   montaje), solo visible y sin grabar GPS; si está oculto o
//   grabando, ese único reintento espera a verse o a terminar.
// - 3D REAL: pitch y bearing de verdad, botones 2D/3D, brújula y
//   gestos táctiles. Edificios 2D con pitch 0; extrusión solo pitch>0.
// - Se crea al montar, como antes de 21eed18; la visibilidad solo
//   gobierna watchdog/reintentos/cámara, nunca la creación. Si el
//   contenedor mide 0, primer rectángulo >0 o fallback a 1 s.
// - Marcadores propios: inicio verde, destino con bandera y "Estás
//   aquí" con punto azul pulsante, por encima de POI/etiquetas.
// - Un error del mapa nunca toca el GPS, que vive fuera de este
//   componente (GpsTracker), ni la música.
import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
import { CANCUN_CENTER } from '../lib/routes'
import {
  applyPulsoPaint,
  BASEMAP_KEY,
  GENERATED_PULSO_STYLE_ENABLED,
  GUIDE_CASING_WIDTH,
  GUIDE_WIDTH,
  isVectorBasemap,
  resolveInitialBasemap,
  routeColors,
  ROUTE_CASING_WIDTH,
  ROUTE_WIDTH,
  START_MARKER_COLOR,
  styleFor,
  STYLE_LOAD_TIMEOUT_MS,
  TILE_NETWORK_ERROR_LIMIT,
  VECTOR_RETRY_DELAYS_MS,
} from '../lib/mapStyle'
import type { Basemap } from '../lib/mapStyle'
import {
  getStoredTileTemplate,
  invalidateTileTemplate,
  recordMapDiag,
  retryFitsDeadline,
  STYLE_LOAD_MAX_MS,
  watchdogAction,
} from '../lib/map/mapLoad'
import { initialDarkTheme } from '../lib/theme'

export type { Basemap }

interface MapPoint { lat: number; lng: number; penalized?: boolean }
export interface MapMarker extends MapPoint {
  key: string
  emoji: string
  color: string
  popupHtml: string
  /** Tipo de marcador deportivo. Si no se pone, se deduce de la clave
   *  para no tocar a quienes ya lo usan: 'inicio'/'r-inicio' = inicio,
   *  'fin'/'r-fin' = destino, 'ahora'/'yo' = estás aquí. */
  kind?: 'start' | 'finish' | 'you'
}

// Centro por defecto: Cancún centro (definido en lib/routes.ts para
// que quien lo necesite no tenga que importar todo el mapa).
export { CANCUN_CENTER }

// Los estilos viven en lib/mapStyle.ts: 'sport' es el vector PULSO
// según tema, 'dark' es Oscuro ciruela (mismo vector) y 'satellite'
// es Esri World Imagery + referencia (Esri usa /tile/{z}/{y}/{x}).

function routeGeo(points: MapPoint[], segmented = false): FeatureCollection {
  if (!segmented) {
    return {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: points.map((p) => [p.lng, p.lat]) },
        properties: {},
      }],
    }
  }
  // Ruta grabada por segmentos (1.0.41): cada tramo lleva `penalized`
  // según su punto destino; rosa válido, azul penalizado. Rutas
  // viejas sin el campo salen todas rosa.
  const features: FeatureCollection['features'] = []
  for (let i = 1; i < points.length; i++) {
    const penalized = !!points[i].penalized
    const last = features[features.length - 1]
    if (last && last.properties?.penalized === penalized && last.geometry.type === 'LineString') {
      last.geometry.coordinates.push([points[i].lng, points[i].lat])
    } else {
      features.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [[points[i - 1].lng, points[i - 1].lat], [points[i].lng, points[i].lat]],
        },
        properties: { penalized },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

// Tipo deportivo del marcador: explícito en `kind`, o deducido de la
// clave para no tocar a quienes ya lo usan (GpsTracker pasa 'inicio'
// y 'ahora'; SessionsTab pasa 'r-inicio', 'r-fin' y 'yo').
function resolveMarkerKind(m: MapMarker): 'start' | 'finish' | 'you' | undefined {
  if (m.kind) return m.kind
  if (m.key === 'inicio' || m.key === 'r-inicio') return 'start'
  if (m.key === 'fin' || m.key === 'r-fin') return 'finish'
  if (m.key === 'ahora' || m.key === 'yo') return 'you'
  return undefined
}

// Auto-reintento de calles: una vez por incidente de conexión, no
// por montaje. Vive a nivel de módulo porque Entrenar/Sesiones/Rutas
// montan su propio MapView y remontar no debe dar otro reintento
// gratis; se cierra el incidente cuando un tile vectorial confirma
// calles (o cuando Luis reintenta/cambia de fondo a mano).
let autoRetriedIncident = false

// Paleta PULSO para marcadores genéricos: los colores viejos que
// pasan algunos llamadores (rojo/teal/azul noche) se traducen aquí,
// en un solo sitio, sin tocar a cada llamador.
const MARKER_COLOR_ALIASES: Record<string, string> = {
  '#E63946': '#E8437A',
  '#14B8A6': '#4E937A',
  '#0A1B2E': '#3A2E35',
}
function markerColor(color: string): string {
  return MARKER_COLOR_ALIASES[color.toUpperCase()] ?? color
}

function dotElement(m: MapMarker): HTMLDivElement {
  const kind = resolveMarkerKind(m)
  if (kind === 'you') {
    // Ubicación actual: punto azul pulsante (animación en index.css).
    const el = document.createElement('div')
    el.className = 'pulso-you-marker'
    el.innerHTML = '<span class="pulso-you-ring"></span><span class="pulso-you-dot"></span>'
    return el
  }
  const el = document.createElement('div')
  if (kind === 'start') {
    el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:${START_MARKER_COLOR};color:#fff;font-size:18px;border:2px solid #fff;box-shadow:0 2px 8px rgba(58,46,53,.45);`
    el.textContent = '▶'
    return el
  }
  if (kind === 'finish') {
    el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:#FFF9F0;color:#3A2E35;font-size:19px;border:2px solid #E8437A;box-shadow:0 2px 8px rgba(58,46,53,.45);`
    el.textContent = '🏁'
    return el
  }
  el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:${markerColor(m.color)};color:#fff;font-size:19px;border:2px solid #FFF9F0;box-shadow:0 2px 8px rgba(58,46,53,.45);`
  el.textContent = m.emoji
  return el
}

export default function MapView({
  center = CANCUN_CENTER,
  zoom = 14,
  points,
  guidePoints,
  markers,
  height = 220,
  follow = false,
  offlineNote,
  // "Volver a la ruta": punto de la guía más cercano a ti + contador.
  // Cuando el contador cambia, el mapa se centra en ese punto.
  focus,
  focusKey = 0,
  // Grabando/pausado GPS: al recuperar conexión no se cambia el mapa
  // de golpe; el reintento de calles queda manual (spec §11.6).
  gpsRecording = false,
  // B2: posición conocida aunque aún no haya puntos grabados (el GPS
  // ya dio un fix al abrir Entrenar). Activa el botón «◎ Ubicación»
  // y es el centro de locateMe cuando no hay ruta.
  userPosition,
  // Modo inmersivo (Sesiones → Mapa, Fase 1): el mapa deja de ser una
  // tarjeta de altura fija y llena el contenedor que le da quien lo
  // monta (100% de alto, sin rounded/border/shadow). Los controles
  // flotantes bajan con .pulso-map-controls-top para no quedar debajo
  // de la barra de estado ni de la pastilla flotante. Sin immersive,
  // todo queda como antes (tarjeta con altura en px).
  immersive = false,
  // Tarjeta de estadísticas flotando sobre el mapa (GpsTracker: solo
  // grabando/en pausa con la hoja contraída). La fila de atribución
  // sube por encima de ella (ver JSX abajo).
  statsCardFloating = false,
  // Rumbo GPS del trazo (GpsTracker, spec §4): grados 0–360, null
  // sin rumbo. Con followHeading, el mapa gira siguiéndolo.
  heading,
  followHeading,
  // Ruta que se está dibujando (Explorar › Crear ruta) y el toque
  // que añade puntos: solo activos cuando quien monta el mapa los pasa.
  drawPoints,
  onMapClick,
}: {
  center?: MapPoint
  zoom?: number
  points?: MapPoint[]
  /** Ruta recomendada como guía: línea punteada lila de referencia. */
  guidePoints?: MapPoint[]
  markers?: MapMarker[]
  height?: number
  follow?: boolean
  /** Texto que se muestra sin internet (cada uso pone el suyo). */
  offlineNote?: string
  /** Grabando o en pausa GPS (sin reintento automático al volver la red). */
  gpsRecording?: boolean
  /** Posición actual conocida sin puntos grabados (B2). */
  userPosition?: MapPoint
  /** Punto al que centrar el mapa cuando focusKey cambia. */
  focus?: MapPoint | null
  focusKey?: number
  /** Modo inmersivo: altura 100% del contenedor, sin estilo de tarjeta. */
  immersive?: boolean
  /** La tarjeta de estadísticas flota sobre el mapa (grabando/en pausa
   *  con la hoja contraída): la fila de atribución y el aviso suben
   *  para no taparla ni quedar tapados por ella. */
  statsCardFloating?: boolean
  /** Rumbo GPS del trazo (GpsTracker, spec §4): grados 0–360, null
   *  sin rumbo. Con followHeading, el mapa gira siguiéndolo. */
  heading?: number | null
  followHeading?: boolean
  /** Ruta que se está dibujando: línea rosa punteada con los puntos
   *  tocados en el mapa (Explorar › Crear ruta). */
  drawPoints?: MapPoint[]
  /** Tocar el mapa en modo dibujo: añade un punto a la ruta. */
  onMapClick?: (p: MapPoint) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Visibilidad real para watchdog/reintentos/cámara. Nunca bloquea
  // la creación del mapa (regresión 1.0.37–1.0.39).
  const mapVisibleRef = useRef(false)
  const [mapCreatedTick, setMapCreatedTick] = useState(0)
  const styleDataDiagAttemptRef = useRef(0)
  // Trabajo diferido mientras el mapa está oculto (otra pestaña o
  // app en segundo plano): el mapa oculto NO mueve la cámara
  // (easeTo/fitBounds descargarían tiles de otra zona) ni aplica
  // estilos nuevos; setData de ruta/guía sí sigue en vivo. Al
  // volver a ser visible se aplica el estilo pendiente y se
  // recentra con el último movimiento pedido.
  const pendingCameraRef = useRef<(() => void) | null>(null)
  const pendingStyleRef = useRef<{ next: Basemap; opts: { keepTiles?: boolean; forceReload?: boolean } } | null>(null)
  function isMapVisible(): boolean {
    const el = containerRef.current
    return mapVisibleRef.current && document.visibilityState === 'visible' &&
      !!el && el.clientWidth > 0 && el.clientHeight > 0
  }
  function moveCamera(move: () => void) {
    if (isMapVisible()) move()
    else pendingCameraRef.current = move
  }
  const gpsRecordingRef = useRef(gpsRecording)
  gpsRecordingRef.current = gpsRecording
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const mapRef = useRef<maplibregl.Map | null>(null)
  const markersRef = useRef<maplibregl.Marker[]>([])
  const fittedRef = useRef<string>('')
  const [online, setOnline] = useState(() => navigator.onLine)
  const [is3d, setIs3d] = useState(false)
  // Brújula (spec §3): bearing real del mapa, suscrito al evento
  // `rotate` de MapLibre (gesto de dos dedos, easeTo, seguir rumbo).
  // La aguja «N» rota con él; tocar la brújula vuelve al norte y
  // apaga el seguimiento de rumbo.
  const [bearing, setBearing] = useState(0)
  // Alto real del área del mapa (corrección ronda 1 etapa 3): en
  // inmersivo con la hoja media el área queda baja y la columna
  // derecha completa (brújula+rumbo+Ubicación+ⓘ+zoom+2D/3D) se
  // recortaba por abajo. Se mide el contenedor y con área baja se
  // esconden zoom y 2D/3D, como compactControls en mapas bajos;
  // al contraer la hoja el área crece y vuelven solos.
  const [mapAreaH, setMapAreaH] = useState(0)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setMapAreaH(el.clientHeight))
    ro.observe(el)
    setMapAreaH(el.clientHeight)
    return () => ro.disconnect()
  }, [])
  // Seguimiento de rumbo en curso: se enciende cuando GpsTracker lo
  // pide (grabando/en pausa con rumbo válido) y se apaga al tocar la
  // brújula o cuando GpsTracker deja de pedirlo (pausa/terminar).
  const [headingFollow, setHeadingFollow] = useState(false)
  useEffect(() => { setHeadingFollow(!!followHeading) }, [followHeading])
  // Seguir rumbo: cuando el rumbo cambia > 10° respecto al bearing
  // actual, easeTo con el nuevo bearing sin tocar pitch/zoom/centro.
  // Sin rumbo (parado, sin fix) no se gira solo.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !headingFollow || heading == null) return
    const current = map.getBearing()
    const diff = Math.abs(((heading - current + 540) % 360) - 180)
    if (diff > 10) moveCamera(() => map.easeTo({ bearing: heading, duration: 500 }))
  }, [heading, headingFollow])
  // Seguimiento en vivo: con follow, el mapa centra tu posición en
  // cada fix GPS. ANTES el mapa "no se movía": en realidad los puntos
  // nunca llegaban (la distancia se quedaba en 0 por el filtro de
  // velocidad, ver GpsTracker), así que no había nada que seguir. Con
  // los puntos fluyendo, el mapa sí se mueve. Además, si el usuario
  // arrastra el mapa, el seguimiento se suelta (como en las apps de
  // running) y sale el botón "📍 Seguirme" para volver a centrarte.
  const [following, setFollowing] = useState(follow)
  const followingRef = useRef(follow)
  const prevFollowRef = useRef(follow)
  function setFollowingBoth(v: boolean) {
    followingRef.current = v
    setFollowing(v)
  }
  // Si follow se vuelve a activar (nueva grabación), se retoma el
  // seguimiento; si se apaga, se suelta.
  useEffect(() => {
    if (follow !== prevFollowRef.current) {
      prevFollowRef.current = follow
      setFollowingBoth(follow)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow])
  const [webglFailed, setWebglFailed] = useState(false)
  // Pérdida de contexto WebGL al apagar/encender la pantalla: Android
  // suspende la WebView y el canvas pierde su contexto. ANTES este
  // evento ponía el mensaje permanente "no soporta el mapa 3D" y el
  // mapa quedaba en negro aunque el GPS siguiera grabando. Ahora se
  // distingue: pérdida transitoria (contextLost, se recupera) de
  // WebGL realmente no soportado (webglFailed, mensaje permanente).
  const [contextLost, setContextLost] = useState(false)
  const contextLostRef = useRef(false)
  // Forzar recreación del mapa (remontar): se usa cuando el contexto
  // se perdió y no se restauró solo al volver a primer plano.
  const [mapKey, setMapKey] = useState(0)
  const recreateTriedRef = useRef(false)
  const [basemap, setBasemap] = useState<Basemap>(() => {
    try {
      return resolveInitialBasemap(localStorage.getItem(BASEMAP_KEY))
    } catch { /* sin localStorage: Deportivo PULSO */ }
    return 'sport'
  })
  const basemapRef = useRef(basemap)
  basemapRef.current = basemap
  // Tema de la app (claro marfil / oscuro ciruela): Deportivo lo
  // sigue (mismo vector PULSO claro↔oscuro). Se observa data-theme
  // en <html>, que applyThemeChrome
  // actualiza al alternar luna/sol sin remontar el mapa.
  const [darkTheme, setDarkTheme] = useState(() => initialDarkTheme())
  const darkThemeRef = useRef(darkTheme)
  darkThemeRef.current = darkTheme
  useEffect(() => {
    const read = () => {
      const v = document.documentElement.dataset.theme
      if (v === 'pulso-dark') setDarkTheme(true)
      else if (v === 'pulso') setDarkTheme(false)
    }
    read()
    const mo = new MutationObserver(read)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])
  // Carga y respaldo vector → satélite: pastilla hasta el primer tile
  // real; watchdog de 12 s con red y mapa visible. La grabación GPS
  // vive fuera y no se afecta.
  const [streetsVisible, setStreetsVisible] = useState(false)
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [showSources, setShowSources] = useState(false)
  // Pulido 1.0.19 (Entrenar limpio): un solo botón «Capas» despliega
  // Deportivo / Oscuro ciruela / Satélite y se cierra al elegir.
  const [showLayers, setShowLayers] = useState(false)
  // Paso del respaldo: 0 = fondo elegido, 1 = satélite automático por
  // fallo vectorial (nunca persistido; la preferencia queda intacta).
  const fallbackStepRef = useRef(0)
  // Último fondo vectorial elegido a mano: destino de «Reintentar
  // calles» y de tocar Deportivo/Oscuro ciruela desde el respaldo.
  const preferredVectorRef = useRef<'sport' | 'dark'>(basemap === 'dark' ? 'dark' : 'sport')
  const tileNetworkErrorCountRef = useRef(0)
  const streetsVisibleRef = useRef(false)
  // Tile confirmado (solo sourcedata con tile): solo esto cancela el
  // watchdog y apaga la pastilla. style.load sin tiles no confirma.
  const tilesConfirmedRef = useRef(false)
  const offlineFailedRef = useRef(false)
  const styleTimerRef = useRef<number | null>(null)
  const vectorRetryCountRef = useRef(0)
  const vectorRetryTimerRef = useRef<number | null>(null)
  // Reloj del incidente vectorial (1.0.39): tiempo VISIBLE acumulado
  // desde que se empezó a cargar calles sin confirmar. Ocultar la
  // pestaña/app lo pausa; focus/pageshow no lo reinicia. Con avance
  // el watchdog extiende hasta STYLE_LOAD_MAX_MS en vez de recargar.
  const incidentElapsedBaseRef = useRef(0)
  const incidentVisibleSinceRef = useRef<number | null>(null)
  const progressRef = useRef(false)
  const attemptRef = useRef(0)
  const templateFallbackTriedRef = useRef(false)
  const fallbackNoticeTimerRef = useRef<number | null>(null)
  const pitch3dRef = useRef(false)
  // Puntos actuales para re-dibujar la ruta cuando cambia el estilo
  // (setStyle puede borrar las capas propias: hay que reponerlas).
  const pointsRef = useRef<MapPoint[] | undefined>(points)
  pointsRef.current = points
  const guideRef = useRef<MapPoint[] | undefined>(guidePoints)
  guideRef.current = guidePoints
  const drawRef = useRef<MapPoint[] | undefined>(drawPoints)
  drawRef.current = drawPoints
  const onMapClickRef = useRef(onMapClick)
  onMapClickRef.current = onMapClick

  function setStreetsVisibleBoth(v: boolean) {
    streetsVisibleRef.current = v
    if (!v) tilesConfirmedRef.current = false
    setStreetsVisible(v)
  }
  function clearStyleTimer() {
    if (styleTimerRef.current !== null) {
      window.clearTimeout(styleTimerRef.current)
      styleTimerRef.current = null
    }
  }
  function clearVectorRetryTimer() {
    if (vectorRetryTimerRef.current !== null) {
      window.clearTimeout(vectorRetryTimerRef.current)
      vectorRetryTimerRef.current = null
    }
  }
  function resetVectorRetries() {
    clearVectorRetryTimer()
    vectorRetryCountRef.current = 0
  }
  function incidentElapsedMs(): number {
    const since = incidentVisibleSinceRef.current
    return incidentElapsedBaseRef.current + (since === null ? 0 : Date.now() - since)
  }
  function pauseIncidentClock() {
    if (incidentVisibleSinceRef.current !== null) {
      incidentElapsedBaseRef.current += Date.now() - incidentVisibleSinceRef.current
      incidentVisibleSinceRef.current = null
    }
  }
  function resumeIncidentClock() {
    if (incidentVisibleSinceRef.current === null && !tilesConfirmedRef.current) {
      incidentVisibleSinceRef.current = Date.now()
    }
  }
  /** Nuevo incidente: presupuesto de 25 s desde cero (crear mapa,
   *  reintento manual, cambio de fondo). */
  function resetIncident() {
    incidentElapsedBaseRef.current = 0
    incidentVisibleSinceRef.current = null
    progressRef.current = false
    attemptRef.current = 1
    templateFallbackTriedRef.current = false
  }
  /** Avance real sin tile todavía: el servidor responde y el estilo
   *  vive; el watchdog extenderá en vez de descartar el progreso. */
  function markProgress(kind: string) {
    if (progressRef.current || tilesConfirmedRef.current) return
    progressRef.current = true
    recordMapDiag('avance', {
      ms: incidentElapsedMs(),
      attempt: attemptRef.current,
      note: kind,
    })
  }
  function showFallbackNotice(msg: string, persistent = false) {
    if (fallbackNoticeTimerRef.current !== null) {
      window.clearTimeout(fallbackNoticeTimerRef.current)
      fallbackNoticeTimerRef.current = null
    }
    setFallbackNotice(msg)
    if (persistent) return
    fallbackNoticeTimerRef.current = window.setTimeout(() => {
      fallbackNoticeTimerRef.current = null
      setFallbackNotice(null)
    }, 8000)
  }
  function clearFallbackNotice() {
    if (fallbackNoticeTimerRef.current !== null) {
      window.clearTimeout(fallbackNoticeTimerRef.current)
      fallbackNoticeTimerRef.current = null
    }
    setFallbackNotice(null)
  }
  function isDarkMap(): boolean {
    return basemapRef.current === 'dark' ||
      (basemapRef.current === 'sport' && darkThemeRef.current)
  }
  // Edificios: relleno 2D con pitch 0, extrusión solo con pitch > 0
  // (spec §11.3). Se reaplica en cada style.load y al inclinar.
  function applyBuildingPitch(map: maplibregl.Map) {
    const pitched = map.getPitch() > 0.5
    pitch3dRef.current = pitched
    try {
      if (map.getLayer('building')) {
        map.setLayoutProperty('building', 'visibility', pitched ? 'none' : 'visible')
      }
      if (map.getLayer('building-3d')) {
        map.setLayoutProperty('building-3d', 'visibility', pitched ? 'visible' : 'none')
      }
    } catch { /* estilo aún cargando: style.load lo reaplica */ }
  }
  // Capas propias ruta/guía/dibujo: idempotente y con colores según
  // tema. Van antes de poi_transit (orden §11.4: etiquetas de calle
  // < ruta/guía < tránsito < POI deporte/lugar < marcadores DOM):
  // el tránsito queda encima de la ruta, no tapado por ella. En
  // satélite no hay esa capa y quedan encima, como debe ser.
  function ensureOwnLayers(map: maplibregl.Map) {
    try {
      if (!map.isStyleLoaded()) return
    } catch { return }
    const colors = routeColors(isDarkMap(), basemapRef.current === 'satellite')
    const beforeId = map.getLayer('poi_transit') ? 'poi_transit' : undefined
    const lineLayout = { 'line-cap': 'round' as const, 'line-join': 'round' as const }
    const defs: Array<{ id: string; source: string; paint: Record<string, unknown>; filter?: unknown }> = [
      { id: 'guide-casing', source: 'guide', paint: { 'line-color': colors.guideCasing, 'line-width': GUIDE_CASING_WIDTH, 'line-opacity': 0.9 } },
      { id: 'guide', source: 'guide', paint: { 'line-color': colors.guide, 'line-width': GUIDE_WIDTH, 'line-dasharray': [2, 1.6], 'line-opacity': 0.95 } },
      { id: 'draw-casing', source: 'draw', paint: { 'line-color': colors.casing, 'line-width': ROUTE_CASING_WIDTH, 'line-opacity': 0.95 } },
      { id: 'draw', source: 'draw', paint: { 'line-color': colors.line, 'line-width': ROUTE_WIDTH, 'line-dasharray': [1.8, 1.4], 'line-opacity': 1 } },
      { id: 'route-casing', source: 'route', paint: { 'line-color': colors.casing, 'line-width': ROUTE_CASING_WIDTH, 'line-opacity': 0.95 } },
      { id: 'route', source: 'route', paint: { 'line-color': colors.line, 'line-width': ROUTE_WIDTH, 'line-opacity': 1 }, filter: ['!=', ['get', 'penalized'], true] },
      { id: 'route-penalized', source: 'route', paint: { 'line-color': colors.penalized, 'line-width': ROUTE_WIDTH, 'line-opacity': 1 }, filter: ['==', ['get', 'penalized'], true] },
    ]
    try {
      for (const sourceId of ['guide', 'draw', 'route']) {
        if (!map.getSource(sourceId)) {
          map.addSource(sourceId, { type: 'geojson', data: routeGeo([]) })
        }
      }
      for (const def of defs) {
        if (!map.getLayer(def.id)) {
          map.addLayer(
            { id: def.id, type: 'line', source: def.source, layout: lineLayout, paint: def.paint, ...(def.filter ? { filter: def.filter } : {}) } as never,
            beforeId,
          )
        } else {
          for (const [prop, value] of Object.entries(def.paint)) {
            try {
              map.setPaintProperty(def.id, prop as never, value as never)
            } catch { /* paint incompatible: se ignora */ }
          }
        }
      }
      const setData = (sourceId: string, pts: MapPoint[] | undefined, segmented = false) => {
        const src = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined
        if (src) src.setData(routeGeo(pts && pts.length >= 2 ? pts : [], segmented))
      }
      setData('draw', drawRef.current)
      setData('route', pointsRef.current, true)
      setData('guide', guideRef.current)
    } catch { /* estilo en transición: style.load lo repone */ }
  }
  // Aplica un estilo conservando cámara, ruta, guía, dibujo y
  // marcadores: setStyle con diff (misma fuente vectorial = sin
  // re-descargar tiles) y reposición de capas propias al cargar.
  function applyStyle(next: Basemap, opts: { keepTiles?: boolean; forceReload?: boolean } = {}) {
    const map = mapRef.current
    const prev = basemapRef.current
    const keepTiles = opts.keepTiles ||
      (isVectorBasemap(prev) && isVectorBasemap(next) && tilesConfirmedRef.current)
    basemapRef.current = next
    setBasemap(next)
    if (!keepTiles) {
      tileNetworkErrorCountRef.current = 0
      setStreetsVisibleBoth(false)
    }
    if (!map) {
      // Nunca en silencio: queda pendiente y se fuerza la creación;
      // el constructor ya nace con basemapRef = next.
      pendingStyleRef.current = { next, opts }
      recordMapDiag('setstyle-pendiente', { attempt: attemptRef.current, note: `sin-mapa ${next}` })
      setMapKey((k) => k + 1)
      return
    }
    if (!isMapVisible()) {
      pendingStyleRef.current = { next, opts }
      recordMapDiag('setstyle-pendiente', { attempt: attemptRef.current, note: `oculto ${next}` })
      return
    }
    pendingStyleRef.current = null
    // Vector→vector con Liberty URL: mismo estilo, solo repintar
    // claro/oscuro sin recargar tiles ni perder la ruta.
    if (!opts.forceReload && !GENERATED_PULSO_STYLE_ENABLED &&
        isVectorBasemap(prev) && isVectorBasemap(next)) {
      try {
        if (map.isStyleLoaded()) applyPulsoPaint(map, isDarkMap())
      } catch { /* style.load repinta */ }
      recordMapDiag('setstyle-aplicado', { attempt: attemptRef.current, note: `paint ${next}` })
      ensureOwnLayers(map)
      applyBuildingPitch(map)
      return
    }
    try { map.setStyle(styleFor(next, darkThemeRef.current), opts.forceReload ? { diff: false } : undefined) } catch { /* noop */ }
    recordMapDiag('setstyle-aplicado', { attempt: attemptRef.current, note: next })
    const restore = () => {
      if (isVectorBasemap(basemapRef.current) && !GENERATED_PULSO_STYLE_ENABLED) {
        try { applyPulsoPaint(map, isDarkMap()) } catch { /* style.load repinta */ }
      }
      ensureOwnLayers(map)
      applyBuildingPitch(map)
    }
    map.once('style.load', restore)
    map.once('styledata', restore)
    restore()
  }
  // Al volver a ser visible: resize, estilo pendiente y recentrado
  // con el último movimiento de cámara pedido mientras estaba oculto.
  function flushPendingMapWork() {
    if (!isMapVisible()) return
    // Primer frame visible: resize + estilo/cámara pendientes.
    requestAnimationFrame(() => {
      const map = mapRef.current
      if (!map || !isMapVisible()) return
      try { map.resize() } catch { /* noop */ }
      const pendingStyle = pendingStyleRef.current
      if (pendingStyle) {
        pendingStyleRef.current = null
        applyStyle(pendingStyle.next, pendingStyle.opts)
      }
      const pendingCamera = pendingCameraRef.current
      if (pendingCamera) {
        pendingCameraRef.current = null
        pendingCamera()
      }
    })
  }
  function showOfflineNotice() {
    offlineFailedRef.current = true
    showFallbackNotice('Sin conexión · Reintentar calles', true)
  }
  // Reintento automático del vector: un fallo transitorio de
  // TileJSON/tiles (status 0 en LTE) o un watchdog vencido SIN avance
  // no debe mandar directo a satélite. Recargar con diff:false vuelve
  // a pedir TileJSON/sprite/tiles conservando cámara y marcadores;
  // ruta/guía se reponen en style.load. Todo dentro del presupuesto
  // de 25 s del incidente: si la espera ya no cabe, devuelve false
  // (ahí sí toca satélite).
  function scheduleVectorRetry(delayOverride?: number): boolean {
    if (tilesConfirmedRef.current || fallbackStepRef.current >= 1) return false
    if (!isVectorBasemap(basemapRef.current)) return false
    if (vectorRetryTimerRef.current !== null) return true
    if (vectorRetryCountRef.current >= VECTOR_RETRY_DELAYS_MS.length) return false
    const delay = delayOverride ?? VECTOR_RETRY_DELAYS_MS[vectorRetryCountRef.current]
    if (!retryFitsDeadline(incidentElapsedMs(), delay)) return false
    vectorRetryCountRef.current += 1
    clearStyleTimer()
    vectorRetryTimerRef.current = window.setTimeout(() => {
      vectorRetryTimerRef.current = null
      if (tilesConfirmedRef.current || fallbackStepRef.current >= 1) return
      if (!isVectorBasemap(basemapRef.current)) return
      if (!navigator.onLine) {
        showOfflineNotice()
        return
      }
      if (!isMapVisible()) return
      tileNetworkErrorCountRef.current = 0
      progressRef.current = false
      attemptRef.current += 1
      recordMapDiag('reintento', { ms: incidentElapsedMs(), attempt: attemptRef.current })
      applyStyle(basemapRef.current, { forceReload: true })
      armWatchdog({ force: true })
    }, delay)
    return true
  }
  // Watchdog progresivo (1.0.39): revisión a los 12 s de tiempo
  // visible del incidente; con avance se extiende hasta 25 s totales
  // sin recargar; sin avance reintenta dentro del presupuesto y solo
  // al agotarlo va satélite. Sin red, oculto o en segundo plano no
  // se castiga al fondo: el reloj se pausa y se reanuda al verse.
  // Rearmar con un timer ya vivo no reinicia nada (focus/pageshow).
  function armWatchdog(opts: { force?: boolean } = {}) {
    if (tilesConfirmedRef.current) return
    if (!navigator.onLine) {
      if (isVectorBasemap(basemapRef.current)) showOfflineNotice()
      return
    }
    if (!mapVisibleRef.current || document.visibilityState !== 'visible') return
    if (styleTimerRef.current !== null && !opts.force) return
    clearStyleTimer()
    resumeIncidentClock()
    const vector = isVectorBasemap(basemapRef.current)
    const elapsed = vector ? incidentElapsedMs() : 0
    const wait = !vector
      ? STYLE_LOAD_TIMEOUT_MS
      : elapsed < STYLE_LOAD_TIMEOUT_MS
        ? STYLE_LOAD_TIMEOUT_MS - elapsed
        : Math.max(0, STYLE_LOAD_MAX_MS - elapsed)
    styleTimerRef.current = window.setTimeout(() => {
      styleTimerRef.current = null
      if (tilesConfirmedRef.current) return
      if (!navigator.onLine) {
        if (isVectorBasemap(basemapRef.current)) showOfflineNotice()
        return
      }
      if (!mapVisibleRef.current || document.visibilityState !== 'visible') return
      if (isVectorBasemap(basemapRef.current)) {
        const action = watchdogAction({
          elapsedMs: incidentElapsedMs(),
          progress: progressRef.current,
          retriesLeft: VECTOR_RETRY_DELAYS_MS.length - vectorRetryCountRef.current,
        })
        if (action === 'extend') {
          recordMapDiag('watchdog-extendido', {
            ms: incidentElapsedMs(),
            attempt: attemptRef.current,
          })
          armWatchdog({ force: true })
        } else if (action === 'retry') {
          if (!scheduleVectorRetry(0)) fallbackToSatellite()
        } else {
          fallbackToSatellite()
        }
      } else if (fallbackStepRef.current >= 1 && !autoRetriedIncident) {
        // Satélite automático tampoco dibujó: una vuelta al vector
        // antes de quedarse en «Cargando satélite…» para siempre.
        autoRetriedIncident = true
        retryStreets(preferredVectorRef.current, { manual: false })
      } else {
        // Satélite sin tiles: se apaga la pastilla y, si fue elección
        // manual, se avisa con el mismo botón de reintento. Si es el
        // respaldo automático, su aviso ya está puesto.
        setStreetsVisibleBoth(true)
        if (fallbackStepRef.current === 0) {
          showFallbackNotice('Sin satélite por ahora · Reintentar calles', true)
        }
      }
    }, wait)
  }
  // Vector sin calles con red: satélite Esri con aviso tocable. La
  // preferencia guardada no se toca (respaldo nunca persistido).
  function fallbackToSatellite() {
    if (fallbackStepRef.current >= 1) return
    clearVectorRetryTimer()
    recordMapDiag('satelite', { ms: incidentElapsedMs(), attempt: attemptRef.current })
    fallbackStepRef.current = 1
    offlineFailedRef.current = false
    showFallbackNotice('Sin calles por ahora · Reintentar calles', true)
    applyStyle('satellite')
    armWatchdog({ force: true })
  }
  // Reintento manual (aviso o Capas) o automático único al recuperar
  // conexión: vuelve al vector preferido y rearma el watchdog. El
  // manual cierra el incidente anterior (nuevo intento de Luis); el
  // automático no, para no entrar en bucle si vuelve a fallar.
  function retryStreets(
    target: 'sport' | 'dark' = preferredVectorRef.current,
    opts: { manual?: boolean } = {},
  ) {
    if (opts.manual !== false) autoRetriedIncident = false
    resetVectorRetries()
    resetIncident()
    fallbackStepRef.current = 0
    offlineFailedRef.current = false
    preferredVectorRef.current = target
    clearFallbackNotice()
    recordMapDiag('intento-inicio', {
      attempt: 1,
      note: GENERATED_PULSO_STYLE_ENABLED
        ? (getStoredTileTemplate() ? 'plantilla' : 'tilejson')
        : 'liberty-url',
    })
    applyStyle(target, { forceReload: true })
    if (!navigator.onLine) showOfflineNotice()
    else armWatchdog({ force: true })
  }
  function onFallbackNoticeTap() {
    retryStreets()
  }
  // Auto-reintento al recuperar conexión: una vez por incidente,
  // solo visible y sin grabar GPS. Si en ese momento está oculto o
  // grabando, no se consume: se intenta al hacerse visible o al
  // terminar la grabación (mismo incidente, no por montaje).
  function maybeAutoRetry(): boolean {
    const needsRetry = fallbackStepRef.current >= 1 || offlineFailedRef.current
    if (
      !needsRetry || autoRetriedIncident || !navigator.onLine ||
      !isMapVisible() || gpsRecordingRef.current
    ) return false
    autoRetriedIncident = true
    retryStreets(preferredVectorRef.current, { manual: false })
    return true
  }

  useEffect(() => {
    const goOnline = () => {
      setOnline(true)
      if (!maybeAutoRetry() && !tilesConfirmedRef.current) armWatchdog()
    }
    const goOffline = () => {
      setOnline(false)
      pauseIncidentClock()
      clearStyleTimer()
      if (isVectorBasemap(basemapRef.current) && !tilesConfirmedRef.current) {
        showOfflineNotice()
      }
    }
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!gpsRecording) maybeAutoRetry()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpsRecording])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const applyVisibility = (visible: boolean) => {
      const wasVisible = mapVisibleRef.current
      mapVisibleRef.current = visible
      if (visible !== wasVisible) {
        recordMapDiag('visibilidad', {
          attempt: attemptRef.current,
          note: `io=${visible ? 1 : 0} doc=${document.visibilityState} ${el.clientWidth}x${el.clientHeight}`,
        })
      }
      if (!visible) {
        pauseIncidentClock()
        clearStyleTimer()
        clearVectorRetryTimer()
        return
      }
      if (!wasVisible) {
        if (contextLostRef.current && mapRef.current) {
          // El contexto se perdió estando oculto: recrear ahora que
          // se ve, no antes (recrear oculto descargaría tiles).
          contextLostRef.current = false
          setContextLost(false)
          setMapKey((k) => k + 1)
          return
        }
        if (!mapRef.current) setMapKey((k) => k + 1)
        flushPendingMapWork()
        if (!maybeAutoRetry() && !tilesConfirmedRef.current) armWatchdog()
      }
    }
    const rect = el.getBoundingClientRect()
    applyVisibility(rect.width > 0 && rect.height > 0)
    if (typeof IntersectionObserver === 'undefined') {
      applyVisibility(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => applyVisibility(entries.some((e) => e.isIntersecting && e.intersectionRatio > 0)),
      { threshold: 0.01 },
    )
    io.observe(el)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Crear el mapa al montar (como antes de 21eed18), nunca tras una
  // compuerta de visibilidad. Si el contenedor mide 0 se espera el
  // primer rectángulo >0, con fallback forzado a 1 s registrado.
  useEffect(() => {
    const el = containerRef.current
    if (!el || mapRef.current) return
    let cancelled = false
    let cleanupMap: (() => void) | null = null
    const createMap = (forcedFallback = false) => {
    if (cancelled || mapRef.current) return
    let map: maplibregl.Map
    try {
      map = new maplibregl.Map({
        container: el,
        style: styleFor(basemapRef.current, darkThemeRef.current),
        center: [center.lng, center.lat],
        zoom,
        pitch: 0,
        bearing: 0,
        maxPitch: 60,
        // El vector llega hasta zoom 14 y se sigue dibujando por
        // sobrezoom hasta 19 sin quedarse en blanco.
        maxZoom: 19,
        // Atribución completa visible (no compacta tras gesto): cadena
        // OpenFreeMap/OpenMapTiles/OpenStreetMap o Esri/Maxar (§11.8).
        attributionControl: { compact: false },
        dragRotate: true,
        touchPitch: true,
        touchZoomRotate: true,
      })
    } catch (err) {
      recordMapDiag('constructor-error', {
        attempt: attemptRef.current,
        note: `${el.clientWidth}x${el.clientHeight} ${err instanceof Error ? err.message : 'error'}`,
      })
      const probe = document.createElement('canvas')
      const hasGl = !!(probe.getContext('webgl') || probe.getContext('webgl2'))
      if (!hasGl) {
        setWebglFailed(true)
      } else if (!recreateTriedRef.current) {
        recreateTriedRef.current = true
        setTimeout(() => setMapKey((k) => k + 1), 1000)
      } else {
        setWebglFailed(true)
      }
      return
    }
    map.on('style.load', () => {
      if (!tilesConfirmedRef.current) {
        recordMapDiag('style-load', { ms: incidentElapsedMs(), attempt: attemptRef.current })
        markProgress('style.load')
      }
      if (isVectorBasemap(basemapRef.current) && !GENERATED_PULSO_STYLE_ENABLED) {
        applyPulsoPaint(map, isDarkMap())
      }
      ensureOwnLayers(map)
      applyBuildingPitch(map)
    })
    map.on('styledata', () => {
      if (styleDataDiagAttemptRef.current !== attemptRef.current) {
        styleDataDiagAttemptRef.current = attemptRef.current
        recordMapDiag('styledata', { ms: incidentElapsedMs(), attempt: attemptRef.current })
      }
    })
    map.on('load', () => ensureOwnLayers(map))
    // Solo un tile real confirma calles: apaga la pastilla, cancela el
    // watchdog y limpia el aviso de respaldo si el vector dibujó.
    map.on('sourcedata', (e) => {
      if (e.sourceId === 'route' || e.sourceId === 'guide' || e.sourceId === 'draw') return
      if (!e.tile) {
        // La fuente respondió (TileJSON/plantilla viva): avance.
        markProgress('sourcedata')
        return
      }
      tileNetworkErrorCountRef.current = 0
      if (!tilesConfirmedRef.current) {
        recordMapDiag('primer-tile', {
          ms: incidentElapsedMs(),
          attempt: attemptRef.current,
          note: isVectorBasemap(basemapRef.current) ? 'calles' : 'satelite',
        })
      }
      tilesConfirmedRef.current = true
      pauseIncidentClock()
      clearStyleTimer()
      resetVectorRetries()
      setStreetsVisibleBoth(true)
      if (isVectorBasemap(basemapRef.current)) {
        offlineFailedRef.current = false
        // Calles confirmadas: incidente cerrado, el próximo fallo
        // tendrá su propio auto-reintento.
        autoRetriedIncident = false
        if (fallbackStepRef.current === 0) clearFallbackNotice()
      } else if (fallbackStepRef.current === 0) {
        clearFallbackNotice()
      }
    })
    // Errores antes de dibujar: sprite/glifos NO son fatales (las
    // calles dibujan sin iconos/etiquetas); TileJSON/tiles sí, pero
    // primero reintentan el vector y solo al agotarse va satélite.
    // Sin red, aviso offline honesto y el vector se queda. Ya con
    // calles, un error suelto no arranca el mapa de las manos.
    map.on('error', (e) => {
      if (tilesConfirmedRef.current) return
      const ev = e as unknown as { tile?: unknown; sourceId?: string; error?: { status?: number; message?: string } }
      if (basemapRef.current === 'satellite') {
        // Satélite manual sin tiles: pastilla fuera y aviso tocable,
        // sin esperar al watchdog. En respaldo automático el aviso
        // de calles ya está puesto y no se pisa.
        if (ev.tile && navigator.onLine) {
          tileNetworkErrorCountRef.current += 1
          if (tileNetworkErrorCountRef.current >= TILE_NETWORK_ERROR_LIMIT) {
            setStreetsVisibleBoth(true)
            if (fallbackStepRef.current === 0) {
              showFallbackNotice('Sin satélite por ahora · Reintentar calles', true)
            }
          }
        }
        return
      }
      if (!navigator.onLine) {
        showOfflineNotice()
        return
      }
      if (ev.tile) {
        const status = ev.error?.status
        // Plantilla fechada caducada (rotó en OpenFreeMap): 404/410
        // en tiles con plantilla guardada → invalidarla y recargar
        // una vez por incidente ya con TileJSON, sin caer a satélite.
        if (
          GENERATED_PULSO_STYLE_ENABLED &&
          (status === 404 || status === 410) &&
          !templateFallbackTriedRef.current &&
          getStoredTileTemplate()
        ) {
          templateFallbackTriedRef.current = true
          invalidateTileTemplate()
          recordMapDiag('plantilla-invalida', {
            ms: incidentElapsedMs(),
            attempt: attemptRef.current,
            status,
          })
          tileNetworkErrorCountRef.current = 0
          progressRef.current = false
          attemptRef.current += 1
          applyStyle(basemapRef.current, { forceReload: true })
          armWatchdog({ force: true })
          return
        }
        markProgress('error-tile')
        recordMapDiag('error', {
          ms: incidentElapsedMs(),
          attempt: attemptRef.current,
          status,
          note: 'tile',
        })
        tileNetworkErrorCountRef.current += 1
        if (tileNetworkErrorCountRef.current >= TILE_NETWORK_ERROR_LIMIT) {
          if (!scheduleVectorRetry()) fallbackToSatellite()
        }
        return
      }
      const msg = ev.error?.message || ''
      // Sprite/glifos/fuentes: iconos o etiquetas pueden faltar,
      // pero las calles sí dibujan; nunca castigar a satélite por eso.
      // Sí cuentan como avance: el servidor está respondiendo.
      if (/sprites?\/|glyph|fonts?\//i.test(msg)) {
        markProgress('error-sprite-glifos')
        recordMapDiag('error', {
          ms: incidentElapsedMs(),
          attempt: attemptRef.current,
          status: ev.error?.status,
          note: 'sprite-glifos',
        })
        return
      }
      // TileJSON de la fuente vectorial (o cualquier error con
      // status de esa fuente): reintentar recargando el estilo.
      if (ev.sourceId === 'openmaptiles' || /tiles\.openfreemap\.org\/planet/i.test(msg)) {
        recordMapDiag('error', {
          ms: incidentElapsedMs(),
          attempt: attemptRef.current,
          status: ev.error?.status,
          note: 'tilejson',
        })
        if (!scheduleVectorRetry()) fallbackToSatellite()
      }
    })
    setStreetsVisibleBoth(false)
    tileNetworkErrorCountRef.current = 0
    resetIncident()
    recordMapDiag('intento-inicio', {
      attempt: 1,
      note: isVectorBasemap(basemapRef.current)
        ? (GENERATED_PULSO_STYLE_ENABLED
          ? (getStoredTileTemplate() ? 'plantilla' : 'tilejson')
          : 'liberty-url')
        : 'satelite',
    })
    armWatchdog({ force: true })
    map.on('webglcontextlost', (e) => {
      recordMapDiag('webglcontextlost', { ms: incidentElapsedMs(), attempt: attemptRef.current })
      const ev = e as unknown as { preventDefault?: () => void; originalEvent?: { preventDefault?: () => void } }
      try { ev.preventDefault?.(); ev.originalEvent?.preventDefault?.() } catch { /* noop */ }
      contextLostRef.current = true
      setContextLost(true)
    })
    map.on('webglcontextrestored', () => {
      recordMapDiag('webglcontextrestored', { ms: incidentElapsedMs(), attempt: attemptRef.current })
      contextLostRef.current = false
      setContextLost(false)
      if (isMapVisible()) {
        try { map.resize() } catch { /* noop */ }
      }
    })
    map.on('dragstart', () => setFollowingBoth(false))
    map.on('rotate', () => setBearing(map.getBearing()))
    map.on('pitch', () => {
      const pitched = map.getPitch() > 0.5
      if (pitched !== pitch3dRef.current) applyBuildingPitch(map)
    })
    map.on('click', (e) => {
      onMapClickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng })
    })
    mapRef.current = map
    recordMapDiag('mapa-creado', {
      attempt: attemptRef.current,
      note: `${el.clientWidth}x${el.clientHeight}${forcedFallback ? ' fallback-1s' : ''}`,
    })
    recordMapDiag('setstyle-aplicado', {
      attempt: attemptRef.current,
      note: `constructor ${basemapRef.current}`,
    })
    if (pendingStyleRef.current?.next === basemapRef.current) pendingStyleRef.current = null
    setMapCreatedTick((k) => k + 1)
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0 && document.visibilityState === 'visible') {
        map.resize()
      }
    })
    ro.observe(el)
    cleanupMap = () => {
      ro.disconnect()
      clearStyleTimer()
      clearVectorRetryTimer()
      // Los pendientes apuntaban a este mapa; al recrear, ruta y
      // marcadores se reponen por sus efectos (mapKey) y el estilo
      // sale de basemapRef, así que no se ejecutan sobre un mapa muerto.
      pendingCameraRef.current = null
      pendingStyleRef.current = null
      map.remove()
      mapRef.current = null
      markersRef.current = []
      fittedRef.current = ''
      guideFitKeyRef.current = ''
    }
    }
    let waitRo: ResizeObserver | null = null
    let fallbackTimer: number | null = null
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      createMap()
    } else {
      recordMapDiag('visibilidad', {
        attempt: attemptRef.current,
        note: `contenedor-0 doc=${document.visibilityState} ${el.clientWidth}x${el.clientHeight}`,
      })
      waitRo = new ResizeObserver(() => {
        if (el.clientWidth > 0 && el.clientHeight > 0) {
          if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
          waitRo?.disconnect()
          createMap()
        }
      })
      waitRo.observe(el)
      fallbackTimer = window.setTimeout(() => {
        waitRo?.disconnect()
        createMap(true)
      }, 1000)
    }
    return () => {
      cancelled = true
      waitRo?.disconnect()
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
      cleanupMap?.()
    }
    // Al montar y al forzar recreación (mapKey), sin mapCreatedTick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapKey])

  // Deportivo sigue el tema de la app: claro↔oscuro es el mismo
  // vector (misma fuente, tiles conservados), sin remontar el mapa ni
  // tocar ruta/GPS/música. Oscuro ciruela y Satélite no cambian; en
  // respaldo satélite el reintento usará el tema nuevo.
  const prevDarkThemeRef = useRef(darkTheme)
  useEffect(() => {
    if (prevDarkThemeRef.current === darkTheme) return
    prevDarkThemeRef.current = darkTheme
    if (!mapRef.current || basemapRef.current !== 'sport') return
    applyStyle('sport', { keepTiles: tilesConfirmedRef.current })
    if (!tilesConfirmedRef.current) armWatchdog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [darkTheme])

  // Al volver a primer plano: resize, recreación si el contexto WebGL
  // se perdió, y rearmar el watchdog si aún no hay calles.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') {
        pauseIncidentClock()
        clearStyleTimer()
        clearVectorRetryTimer()
        return
      }
      // App en primer plano pero mapa en otra pestaña: no resize, no
      // recrear, no reintentar. Todo eso espera a que el mapa se vea.
      if (!isMapVisible()) return
      if (contextLostRef.current) {
        contextLostRef.current = false
        setContextLost(false)
        setMapKey((k) => k + 1)
        return
      }
      flushPendingMapWork()
      if (!maybeAutoRetry() && !tilesConfirmedRef.current) armWatchdog()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('pageshow', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('pageshow', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  // Ruta grabada + guía: se actualizan sin recrear el mapa. Con
  // seguimiento activo, el mapa sigue la última posición (la
  // grabación en vivo) en cada fix: el mapa se mueve contigo y la
  // ruta se dibuja en tiempo real. Si el estilo aún no cargó (sin
  // fuente 'route'), el centrado se hace igual: antes el efecto
  // salía antes de tiempo y el mapa no se movía hasta el siguiente
  // cambio de puntos.
  const prevPointsLenRef = useRef(0)
  const guideFitKeyRef = useRef('')
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    // Nueva grabación (puntos de 0 a >0): se retoma el seguimiento.
    if (prevPointsLenRef.current === 0 && points && points.length > 0) setFollowingBoth(true)
    prevPointsLenRef.current = points ? points.length : 0
    if (map.getSource('route')) {
      const src = map.getSource('route') as maplibregl.GeoJSONSource
      src.setData(routeGeo(points && points.length >= 2 ? points : [], true))
    }
    if (map.getSource('guide')) {
      const guide = map.getSource('guide') as maplibregl.GeoJSONSource
      guide.setData(routeGeo(guidePoints && guidePoints.length >= 2 ? guidePoints : []))
    }
    if (map.getSource('draw')) {
      const draw = map.getSource('draw') as maplibregl.GeoJSONSource
      draw.setData(routeGeo(drawPoints && drawPoints.length >= 2 ? drawPoints : []))
    }
    // setData sí corre oculto (ruta al día sin descargar tiles); la
    // cámara no: moveCamera difiere el recentrado a cuando se vea.
    if (followingRef.current && points && points.length > 0) {
      const last = userPosition ?? points[points.length - 1]
      moveCamera(() => map.easeTo({ center: [last.lng, last.lat], duration: 400 }))
    } else if ((!points || points.length === 0) && guidePoints && guidePoints.length >= 2) {
      // Solo una vez por guía (sin puntos grabados aún): encuadrarla.
      // Ni en cada fix ni si Luis soltó el seguimiento y movió el mapa.
      const first = guidePoints[0]
      const last = guidePoints[guidePoints.length - 1]
      const key = `${guidePoints.length}:${first.lat},${first.lng}:${last.lat},${last.lng}`
      if (key !== guideFitKeyRef.current) {
        guideFitKeyRef.current = key
        const lngs = guidePoints.map((p) => p.lng)
        const lats = guidePoints.map((p) => p.lat)
        moveCamera(() => map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 30, maxZoom: Math.max(15, zoomRef.current), duration: 400 }))
      }
    }
    // mapCreatedTick/mapKey: al crear/recrear el mapa se repone la ruta
    // y se recentra ya visible, sin esperar al siguiente fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, guidePoints, drawPoints, follow, mapCreatedTick, mapKey, userPosition])

  // "Volver a la ruta": centrar el mapa en el punto de la guía más
  // cercano a ti (el botón está en GpsTracker, que sube focusKey).
  // Solo al cambiar focusKey: el punto cambia con cada fix GPS y
  // recentrar en cada uno pelearía con el follow de la grabación.
  const focusRef = useRef(focus)
  focusRef.current = focus
  const lastFocusKeyRef = useRef(0)
  useEffect(() => {
    const map = mapRef.current
    if (!map || focusKey === 0 || focusKey === lastFocusKeyRef.current) return
    lastFocusKeyRef.current = focusKey
    const f = focusRef.current
    if (!f) return
    moveCamera(() => map.easeTo({ center: [f.lng, f.lat], zoom: 16, duration: 600 }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey])
  // Zoom tardío de Entrenar: si el GPS llega después de montar
  // (zoom 15 → 16), centra una vez en la posición conocida. No
  // pelea con el usuario: solo al subir el zoom pedido.
  const prevZoomRef = useRef(zoom)
  useEffect(() => {
    const prev = prevZoomRef.current
    prevZoomRef.current = zoom
    if (zoom <= prev) return
    const map = mapRef.current
    const target = points && points.length > 0 ? points[points.length - 1] : userPosition
    if (map && target) moveCamera(() => map.easeTo({ center: [target.lng, target.lat], zoom, duration: 500 }))
  }, [zoom, userPosition, points])
  // La primera vez que llega un conjunto nuevo, se encuadra el mapa.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    markersRef.current.forEach((m) => m.remove())
    markersRef.current = []
    const list = markers || []
    list.forEach((m) => {
      const marker = new maplibregl.Marker({ element: dotElement(m) })
        .setLngLat([m.lng, m.lat])
        .setPopup(new maplibregl.Popup({ offset: 20, closeButton: false }).setHTML(m.popupHtml))
        .addTo(map)
      markersRef.current.push(marker)
    })
    const key = list.map((m) => m.key).join('|')
    if (list.length > 0 && key !== fittedRef.current) {
      fittedRef.current = key
      const lngs = list.map((m) => m.lng)
      const lats = list.map((m) => m.lat)
      if (list.length === 1) moveCamera(() => map.easeTo({ center: [list[0].lng, list[0].lat], zoom: Math.max(zoomRef.current, 15), duration: 400 }))
      else moveCamera(() => map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 30, maxZoom: Math.max(15, zoomRef.current), duration: 400 }))
    }
  }, [markers, mapKey, mapCreatedTick])

  // 3D: inclinar a 55° y girar. Volver a 2D endereza (pitch 0, bearing 0).
  function toggle3d() {
    const map = mapRef.current
    if (!map) return
    const next = !is3d
    setIs3d(next)
    moveCamera(() => map.easeTo({ pitch: next ? 55 : 0, bearing: next ? map.getBearing() : 0, duration: 600 }))
  }
  // Volver al norte: la brújula endereza el mapa (bearing 0, sin
  // tocar la inclinación) y apaga el seguimiento de rumbo (spec
  // §3): tocarla es decir «ya no me sigas girando».
  function resetNorth() {
    const map = mapRef.current
    setHeadingFollow(false)
    if (!map) return
    moveCamera(() => map.easeTo({ bearing: 0, duration: 400 }))
  }
  function zoomBy(delta: number) {
    const map = mapRef.current
    if (!map) return
    moveCamera(() => map.zoomTo(map.getZoom() + delta, { duration: 300 }))
  }
  // Centrar en mi posición (B2): con puntos grabados, el último; sin
  // ellos, la posición conocida (userPosition). Vuelve a activar el
  // seguimiento en vivo.
  function locateMe() {
    const map = mapRef.current
    const last = points && points.length > 0 ? points[points.length - 1] : userPosition ?? null
    if (!map || !last) return
    setFollowingBoth(true)
    moveCamera(() => map.easeTo({ center: [last.lng, last.lat], zoom: 16, duration: 600 }))
  }

  // Cambiar fondo Deportivo / Oscuro ciruela / Satélite: la elección
  // manual se guarda. Tocar el vector ya elegido sin calles reintenta;
  // desde el satélite automático, Deportivo/Oscuro ciruela reintentan
  // el vector y Satélite lo vuelve elección manual persistida.
  function switchBasemap(next: Basemap) {
    if (next === basemap) {
      if (fallbackStepRef.current >= 1 && next === 'satellite') {
        fallbackStepRef.current = 0
        clearFallbackNotice()
        try { localStorage.setItem(BASEMAP_KEY, next) } catch { /* sin localStorage */ }
      } else if (isVectorBasemap(next) && !tilesConfirmedRef.current) {
        retryStreets(next)
      }
      return
    }
    resetVectorRetries()
    resetIncident()
    fallbackStepRef.current = 0
    offlineFailedRef.current = false
    autoRetriedIncident = false
    clearFallbackNotice()
    try { localStorage.setItem(BASEMAP_KEY, next) } catch { /* sin localStorage */ }
    if (isVectorBasemap(next)) preferredVectorRef.current = next
    if (!tilesConfirmedRef.current || !isVectorBasemap(next)) {
      recordMapDiag('intento-inicio', {
        attempt: 1,
        note: isVectorBasemap(next)
          ? (GENERATED_PULSO_STYLE_ENABLED
            ? (getStoredTileTemplate() ? 'plantilla' : 'tilejson')
            : 'liberty-url')
          : 'satelite',
      })
    }
    applyStyle(next)
    if (!navigator.onLine && isVectorBasemap(next)) showOfflineNotice()
    else armWatchdog({ force: true })
  }

  if (webglFailed) {
    return (
      <div className={`bg-night p-4 text-center text-sm text-white/80 ${immersive ? 'h-full' : 'rounded-2xl'}`} style={immersive ? undefined : { height }}>
        Tu navegador no soporta el mapa 3D, pero tu ruta se sigue grabando con GPS igual.
      </div>
    )
  }

  // Botón «Seguirme» visible abajo a la derecha; atribución, pastilla
  // y aviso viven abajo a la izquierda sin taparlo (spec §11.5).
  const showFollowBtn = follow && points && points.length > 0 && !following
  // H7: en mapa no inmersivo bajo (por defecto 220 px) la columna
  // completa no cabe: con altura < 300 px se esconden zoom y 2D/3D
  // (el mapa se mueve con gestos) y quedan brújula (58 px), píldora,
  // Ubicación y (i): ~180 px, sin recortar nada ni pisar la fila de
  // atribución. Etapa 3 ronda 1: lo mismo en inmersivo cuando el
  // área medida queda < 460 px (hoja media de Sesiones/Entrenar):
  // la columna completa mide ~400 px con su desplazamiento superior
  // y el 2D/3D salía recortado; al contraer la hoja vuelve sola.
  const compactControls = (!immersive && height < 300) || (immersive && mapAreaH < 460)
  // Píldora de rumbo (spec §3): bearing normalizado a 0–360 y cardinal
  // de 8 puntos. La aguja rota con -bearing: con bearing 90° el norte
  // apunta a la izquierda de la pantalla, así que el signo es negativo
  // (igual que la maqueta, rotate(-heading), y que el NavigationControl
  // de MapLibre); con +bearing la brújula mentiría.
  const normBearing = ((bearing % 360) + 360) % 360
  const bearingCardinal = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(normBearing / 45) % 8]

  return (
    <div className={immersive ? 'relative flex h-full flex-col' : 'relative'}>
      {!online && offlineNote && (
        <p role="alert" className="alert alert-warning mb-2 rounded-3xl px-3 py-2 text-center text-xs font-semibold shadow-md">{offlineNote}</p>
      )}
      <div data-pulso-basemap={basemap} className={`pulso-map ${statsCardFloating ? 'pulso-map-stats-floating ' : ''}relative w-full overflow-hidden ${immersive ? 'min-h-0 flex-1' : 'rounded-2xl border border-night/20 shadow-md shadow-night/20'}`} style={immersive ? undefined : { height }}>
        <div ref={containerRef} className="h-full w-full" />
        {contextLost && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-night/80 p-4 text-center text-sm font-semibold text-white">
            🔄 Recuperando el mapa… tu ruta se sigue grabando con GPS.
          </div>
        )}
        {/* Carga de calles: pastilla pequeña NO bloqueante abajo a la
            izquierda, sobre la atribución (spec §11.5); se apaga con
            el primer tile real. Con stats flotando sube con ella. */}
        {online && !streetsVisible && !webglFailed && (
          <div role="status" className={`pulso-map-loading-pill absolute left-2 z-20 flex max-w-[calc(100%-9rem)] items-center gap-2 rounded-full bg-base-100 px-3 py-1.5 shadow-lg ${statsCardFloating ? 'bottom-[13rem]' : 'bottom-10'}`}>
            <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-base-300 border-t-primary motion-reduce:animate-none" />
            <span className="truncate text-[11px] font-bold text-base-content">
              {basemap === 'satellite' ? 'Cargando satélite…' : 'Cargando calles…'}
            </span>
          </div>
        )}
        {/* Aviso de fallo: él mismo es el botón «Reintentar calles»
            (spec §11.5), abajo a la izquierda sobre la atribución y
            la pastilla; la ✕ aparte solo lo cierra. */}
        {fallbackNotice && (
          <div
            className={`absolute left-2 z-30 flex w-max max-w-[min(320px,calc(100%-1rem))] items-center gap-0.5 rounded-full bg-night/90 py-0.5 pl-3 pr-0.5 shadow-lg ${statsCardFloating ? 'bottom-[15.5rem]' : 'bottom-[4.5rem]'}`}>
            <button type="button" onClick={onFallbackNoticeTap}
              className="flex min-h-11 min-w-0 items-center whitespace-nowrap text-center text-[11px] font-bold text-white">
              {fallbackNotice}
            </button>
            <button type="button" aria-label="Cerrar aviso"
              onClick={(e) => { e.stopPropagation(); clearFallbackNotice() }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-black text-white">
              ✕
            </button>
          </div>
        )}
        {/* Fondo del mapa tras el botón «Capas» (pulido 1.0.19).
            En inmersivo toda la columna baja con
            .pulso-map-controls-top, por debajo de la pastilla
            flotante de Sesiones/Rutas. */}
        <div className="pulso-map-controls-top pulso-map-controls-left absolute left-2 top-2 z-10 flex flex-col items-start gap-1.5">
          {/* Pulido 1.0.19: un solo botón compacto «Capas». Al tocarlo
              se despliegan Deportivo / Oscuro ciruela / Satélite con
              swatch real de cada fondo y seleccionado visible
              (spec §11.5); tocar el vector sin calles reintenta. */}
          <button type="button" onClick={() => setShowLayers((v) => !v)}
            aria-label="Capas del mapa" aria-expanded={showLayers}
            className="flex h-11 items-center gap-1.5 rounded-full bg-base-100/95 px-3.5 text-xs font-black text-base-content shadow-lg">
            <span aria-hidden="true">🗂️</span> Capas
          </button>
          {showLayers && (
            <div className="flex flex-col items-start gap-1.5" role="group" aria-label="Fondo del mapa">
              <button type="button" onClick={() => { switchBasemap('sport'); setShowLayers(false) }} aria-label="Mapa deportivo" aria-pressed={basemap === 'sport'}
                className={`flex min-h-11 w-[184px] items-center gap-2 rounded-2xl px-2.5 text-xs font-black shadow-lg ${basemap === 'sport' ? 'bg-pulso text-night ring-2 ring-night/40' : 'bg-base-100/95 text-base-content'}`}>
                <span aria-hidden="true" className="h-7 w-10 shrink-0 rounded-md border border-night/25" style={{ background: darkTheme
                  ? 'linear-gradient(0deg, transparent 44%, #F06292 45%, #F06292 58%, transparent 59%), linear-gradient(135deg, #1E141D 52%, #23402F 53%, #23402F 68%, #123C42 69%)'
                  : 'linear-gradient(0deg, transparent 44%, #E8437A 45%, #E8437A 58%, transparent 59%), linear-gradient(135deg, #FFF9F0 52%, #B9DFA9 53%, #B9DFA9 68%, #63C2BE 69%)' }} />
                🏃 Deportivo
              </button>
              <button type="button" onClick={() => { switchBasemap('dark'); setShowLayers(false) }} aria-label="Mapa oscuro ciruela" aria-pressed={basemap === 'dark'}
                className={`flex min-h-11 w-[184px] items-center gap-2 rounded-2xl px-2.5 text-xs font-black shadow-lg ${basemap === 'dark' ? 'bg-pulso text-night ring-2 ring-night/40' : 'bg-base-100/95 text-base-content'}`}>
                <span aria-hidden="true" className="h-7 w-10 shrink-0 rounded-md border border-night/25" style={{ background: 'linear-gradient(0deg, transparent 44%, #F06292 45%, #F06292 58%, transparent 59%), linear-gradient(135deg, #1E141D 52%, #23402F 53%, #23402F 68%, #123C42 69%)' }} />
                🌙 Oscuro ciruela
              </button>
              <button type="button" onClick={() => { switchBasemap('satellite'); setShowLayers(false) }} aria-label="Mapa satélite" aria-pressed={basemap === 'satellite'}
                className={`flex min-h-11 w-[184px] items-center gap-2 rounded-2xl px-2.5 text-xs font-black shadow-lg ${basemap === 'satellite' ? 'bg-pulso text-night ring-2 ring-night/40' : 'bg-base-100/95 text-base-content'}`}>
                <span aria-hidden="true" className="h-7 w-10 shrink-0 rounded-md border border-night/25" style={{ background: 'linear-gradient(135deg, #3E6B4A 38%, #7A6A4F 39%, #7A6A4F 64%, #2A5A6B 65%)' }} />
                🛰️ Satélite
              </button>
            </div>
          )}
        </div>
        {/* Controles a la derecha, en columna (decisión maqueta):
            brújula de 58 px arriba, píldora de rumbo debajo
            («N · 0°»), «◎ Ubicación» justo debajo y el botón (i) de
            fuentes debajo de ese; zoom y 2D/3D cierran la columna.
            Sin botón «Girar»: girar sigue por gesto de dos dedos.
            La brújula ocupa el lugar de «⟳ Girar» (eliminado). */}
        <div className="pulso-map-controls-top absolute right-2 top-2 z-10 flex w-[58px] flex-col items-center gap-1.5">
          <button type="button" onClick={resetNorth}
            title="Volver al norte (apaga el seguimiento de rumbo)"
            aria-label="Brújula: volver al norte"
            className="flex h-[58px] w-[58px] items-center justify-center rounded-full bg-base-100/95 shadow-lg">
            <span aria-hidden="true" style={{ transform: `rotate(${-bearing}deg)` }} className="flex flex-col items-center leading-none transition-transform duration-300">
              <span className="text-xs font-black leading-none text-red-600">N</span>
              <span className="text-sm leading-none">▲</span>
            </span>
          </button>
          {/* Píldora de rumbo, debajo de la brújula: cardinal +
              grados del bearing actual (p. ej. «N · 0°»). Solo
              lectura, mismo estilo que los demás controles. */}
          <p aria-label={`Rumbo ${bearingCardinal}, ${Math.round(normBearing)} grados`}
            className="flex w-[58px] items-center justify-center rounded-full bg-base-100/95 px-1 py-1.5 text-[11px] font-black text-base-content shadow-lg">
            {bearingCardinal} · {Math.round(normBearing)}°
          </p>
          <button type="button" onClick={locateMe} disabled={(!points || points.length === 0) && !userPosition} aria-label="Centrar en mi ubicación"
            className="flex w-[58px] flex-col items-center justify-center rounded-full border border-base-300 bg-base-100 py-1.5 text-[11px] font-black leading-tight text-base-content shadow-lg disabled:opacity-80">
            <span aria-hidden="true" className="text-sm leading-none">◎</span>
            Ubicación
          </button>
          {/* ⓘ de fuentes, debajo de Ubicación (antes abajo a la
              derecha, junto a la atribución): abre la hoja de
              fuentes de datos de los mapas. */}
          <button type="button" onClick={() => setShowSources((v) => !v)} aria-label="Fuentes de datos de los mapas" aria-expanded={showSources}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-base-300 bg-base-100/95 text-sm font-black text-base-content shadow-lg">
            ⓘ
          </button>
          {!compactControls && (
            <>
              <button type="button" onClick={() => zoomBy(1)} aria-label="Acercar el mapa"
                className="flex h-11 w-[58px] items-center justify-center rounded-full bg-base-100/95 text-lg font-black text-base-content shadow-lg">+</button>
              <button type="button" onClick={() => zoomBy(-1)} aria-label="Alejar el mapa"
                className="flex h-11 w-[58px] items-center justify-center rounded-full bg-base-100/95 text-lg font-black text-base-content shadow-lg">−</button>
              <button type="button" onClick={toggle3d} aria-label="Cambiar vista 2D o 3D"
                className={`flex h-11 w-[58px] items-center justify-center rounded-full text-xs font-black shadow-lg ${is3d ? 'bg-pulso text-night' : 'bg-base-100/95 text-base-content'}`}>
                {is3d ? '3D ✓' : '2D'}
              </button>
            </>
          )}
        </div>
        {/* Atribución: la compacta de MapLibre (OpenFreeMap ©
            OpenMapTiles Data from OpenStreetMap, o Esri/Maxar en
            satélite) va abajo a la izquierda por CSS, encima de la
            hoja de Sesiones y sin tapar controles ni stats. */}
        {/* Seguimiento soltado al arrastrar: botón para volver a
            centrarte en tu posición en vivo. */}
        {showFollowBtn && (
          <button
            type="button"
            onClick={() => {
              const map = mapRef.current
              const last = points[points.length - 1]
              setFollowingBoth(true)
              if (map && last) moveCamera(() => map.easeTo({ center: [last.lng, last.lat], zoom: 16, duration: 600 }))
            }}
            aria-label="Volver a seguir mi posición"
            className="absolute bottom-2 right-2 z-10 rounded-full bg-pulso px-3 py-1.5 text-xs font-black text-night shadow-lg"
          >
            📍 Seguirme
          </button>
        )}
      </div>
      {/* Hoja de fuentes de datos de los mapas: vive fuera del
          contenedor del mapa (que tiene overflow-hidden y la
          recortaría en mapas bajos) y se ancla abajo a la derecha
          del envoltorio, con la paleta PULSO (marfil/rosa). */}
      {showSources && (
        <div role="dialog" aria-label="Fuentes de datos de los mapas"
          className={`pulso-map-sources absolute right-2 z-30 w-64 max-w-[calc(100%-1rem)] rounded-2xl border border-night/20 p-3 text-left shadow-xl ${statsCardFloating ? 'bottom-[11rem]' : 'bottom-2'}`}>
          {/* Con la tarjeta flotando sube a bottom-[11rem] como la fila:
              a bottom-2 taparía la tarjeta de estadísticas. */}
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-black">Fuentes de datos de los mapas</p>
            <button type="button" onClick={() => setShowSources(false)} aria-label="Cerrar fuentes de datos"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-night/10 text-sm font-black">✕</button>
          </div>
          <ul className="mt-2 space-y-1.5 text-[11px] font-semibold leading-snug">
            <li><a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> — estilo Liberty derivado PULSO (Deportivo / Oscuro ciruela)</li>
            <li>© <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">OpenMapTiles</a> — datos vectoriales del mapa</li>
            <li>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> — datos del mapa base</li>
            <li><a href="https://www.openstreetmap.org/note/new" target="_blank" rel="noreferrer">Mejorar este mapa</a> — reporta una calle o un lugar en OpenStreetMap</li>
            {basemap === 'sport' && !darkTheme && (
              <li><a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">Natural Earth</a> — relieve tenue en tema claro</li>
            )}
            <li><a href="https://www.esri.com/" target="_blank" rel="noreferrer">Esri</a> — satélite (World Imagery y referencia)</li>
            <li><a href="https://www.maxar.com/" target="_blank" rel="noreferrer">Maxar</a> — imágenes de satélite</li>
          </ul>
        </div>
      )}
    </div>
  )
}
