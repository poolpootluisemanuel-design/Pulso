// Mapa deportivo de PULSO con MapLibre GL.
// - Fondo principal: Mapbox (vectorial, con token
//   VITE_MAPBOX_TOKEN): Streets v12 en claro y Dark v11 en oscuro,
//   recoloreados PULSO (marfil/rosa/ciruela, ver lib/mapStyle.ts).
//   Deportivo sigue el tema de la app; Capas conserva Deportivo /
//   Oscuro (Dark siempre) / Satélite manuales.
// - Carga no bloqueante: pastilla pequeña «Cargando calles…» que se
//   apaga con el primer tile real (sourcedata con tile);
//   controles y atribución sólidos desde el inicio.
// - Respaldo honesto adaptativo: 9 s si ni el estilo Mapbox llegó;
//   si style.load ya llegó, hasta ~20 s totales esperando el primer
//   tile real. Después pasa a OpenFreeMap Liberty con aviso corto
//   y reintenta Mapbox en segundo plano hasta 5 veces (45 s por
//   intento, pausas crecientes), pero solo cuando Liberty ya dibujó
//   tiles (precarga fuera de pantalla, sin competir con el respaldo
//   visible); al primer tile real cambia solo a Mapbox.
//   si Liberty tampoco dibuja, satélite de Esri. Tocar el aviso
//   reintenta Mapbox en segundo plano (en satélite solo lo cierra:
//   el reintento desde ahí es el chip «Deportivo»).
//   Tres errores de tile 401/403 (token/cuota) o seis de red antes
//   de dibujar calles disparan el mismo respaldo.
//   Un error del mapa nunca toca el GPS, que vive fuera de este
//   componente (GpsTracker).
// - Sin token, Deportivo es Liberty y Oscuro cae a Esri Dark Gray;
//   publish.sh ya no deja publicar por aire sin token Mapbox.
// - 3D REAL (estilo Strava): pitch (inclinación) y bearing (rotación)
//   de verdad, con botones 2D/3D, girar e inclinar, y gestos táctiles
//   (dos dedos para inclinar/girar). No es un truco de CSS: MapLibre
//   renderiza el mapa en WebGL con perspectiva.
// - Se crea UNA vez y se destruye al desmontar: si se recreara al
//   cambiar de pestaña, el mapa se duplicaría o fallaría.
// - Los marcadores son divs propios (emoji sobre círculo PULSO), no la
//   imagen por defecto. Inicio verde, destino con bandera y "Estás
//   aquí" con punto azul pulsante.
// - Las calles (tiles) necesitan internet. Sin internet el fondo queda
//   claro, pero la ruta y los marcadores sí se dibujan, y el GPS
//   sigue grabando: se avisa con un texto corto.
import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
import { CANCUN_CENTER } from '../lib/routes'
import {
  applyPulsoPaint,
  BASEMAP_KEY,
  darkFallbackStyle,
  GUIDE_COLOR,
  GUIDE_WIDTH,
  LIBERTY_STYLE_URL,
  MAPBOX_BACKGROUND_RETRY_DELAYS_MS,
  MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS,
  MAPBOX_BACKGROUND_RETRY_TIMEOUT_MS,
  mapboxTransformRequest,
  resolveInitialBasemap,
  ROUTE_CASING_COLOR,
  ROUTE_CASING_WIDTH,
  ROUTE_COLOR,
  ROUTE_WIDTH,
  SPORT_FALLBACK,
  sportStyleIsMapbox,
  sportStyleUrl,
  START_MARKER_COLOR,
  styleFor,
  STYLE_LOAD_TIMEOUT_MS,
  STYLE_LOADED_TILE_TIMEOUT_MS,
} from '../lib/mapStyle'
import type { Basemap } from '../lib/mapStyle'
import { initialDarkTheme } from '../lib/theme'

export type { Basemap }

interface MapPoint { lat: number; lng: number }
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

// Los estilos viven en lib/mapStyle.ts: 'sport' es Mapbox Streets v12
// (vectorial, fondo principal; Liberty si no hay token), 'satellite'
// es Esri World Imagery y 'dark' es Esri Canvas Dark Gray (respaldo
// y tercera opción).
// Esri usa /tile/{z}/{y}/{x} (y antes que x), al revés que OSM.

// Errores de tile con 401/403 acumulados para disparar el respaldo.
// N=3: un error suelto puede ser un tile malo o un fallo transitorio
// de red, pero tres errores de autenticación acumulados en el fondo
// deportivo dicen que el token está revocado o la cuota agotada, no
// que falló la red. El contador es acumulativo (no exige que sean
// seguidos sin un tile bueno en medio); se resetea al cambiar de
// fondo o al cargar el estilo.
const TILE_AUTH_ERROR_LIMIT = 3
// Errores de tile por red (sin 401/403) acumulados antes de dibujar
// calles para pasar al respaldo: un tile suelto no, seis seguidos en
// LTE sí dicen que este fondo no va a dibujar a tiempo. Un tile que
// carga resetea el contador. Ya con calles visibles, los errores de
// red no arrancan el mapa de las manos: solo cuentan antes.
const TILE_NETWORK_ERROR_LIMIT = 6

function routeGeo(points: MapPoint[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: points.map((p) => [p.lng, p.lat]) },
      properties: {},
    }],
  }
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
    el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:${START_MARKER_COLOR};color:#fff;font-size:18px;border:2px solid #fff;box-shadow:0 2px 8px rgba(10,27,46,.5);`
    el.textContent = '▶'
    return el
  }
  if (kind === 'finish') {
    el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:#fff;color:#4A2E28;font-size:19px;border:2px solid #D14D72;box-shadow:0 2px 8px rgba(10,27,46,.5);`
    el.textContent = '🏁'
    return el
  }
  el.style.cssText = `display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:${m.color};color:#fff;font-size:19px;border:2px solid #fff;box-shadow:0 2px 8px rgba(10,27,46,.5);`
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
  // Fondo por defecto: quien llama pasa 'satellite' en Isla Mujeres
  // (allí el oscuro es casi todo mar gris). Se conserva el prop por
  // compatibilidad, pero el fondo inicial real lo decide
  // resolveInitialBasemap: la preferencia guardada manda y los
  // usuarios nuevos ven el mapa deportivo ('sport').
  defaultBasemap = 'sport',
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
  defaultBasemap?: Basemap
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
  // Solo el mapa realmente visible reintenta Mapbox: Entrenar y
  // Sesiones quedan montados ocultos y no deben multiplicar ciclos.
  const mapVisibleRef = useRef(false)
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
    if (diff > 10) map.easeTo({ bearing: heading, duration: 500 })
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
    } catch { /* sin localStorage: usa el default que pasó quien llama */ }
    return defaultBasemap
  })
  const basemapRef = useRef(basemap)
  basemapRef.current = basemap
  // Tema de la app (claro marfil / oscuro ciruela): Deportivo lo
  // sigue (Streets v12 ↔ Dark v11, Liberty recoloreado si cayó al
  // respaldo). Se observa data-theme en <html>, que applyThemeChrome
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
  // Carga y respaldo en cadena Mapbox → Liberty → satélite: pastilla
  // pequeña hasta el primer tile real; si no dibuja en 9 s (o en
  // ~20 s totales cuando el estilo Mapbox ya llegó), o
  // acumula 3 tiles 401/403 o 6 de red, pasa al siguiente fondo con
  // aviso honesto. La grabación GPS vive fuera y no se afecta.
  const [, setStyleLoaded] = useState(false)
  // Calles ya dibujables (solo sourcedata con tile real): apaga la
  // pastilla «Cargando calles…» y confirma tiles para el watchdog.
  // style.load solo no basta: puede cargar sin dibujar calles.
  const [streetsVisible, setStreetsVisible] = useState(false)
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  // Pastilla visible mientras un reintento MANUAL de Mapbox está en
  // curso (ver retryMapbox): el reintento corre en segundo plano y
  // sin esto parecía que tocar el aviso no hacía nada. Espejo en
  // estado de manualRetryRef, solo para pintar; la lógica sigue
  // mandando por el ref.
  const [retryingMapbox, setRetryingMapbox] = useState(false)
  const [mapboxRetryWaiting, setMapboxRetryWaiting] = useState(false)
  // ¿El fondo deportivo activo es Mapbox? (para la atribución: el
  // logo de Mapbox y «Improve this map» solo se muestran con Mapbox).
  // Espejo en estado de sportVariantRef, que manda en el respaldo.
  const [sportIsMapbox, setSportIsMapbox] = useState(() => sportStyleIsMapbox())
  // Hoja de fuentes de datos de los mapas (botón ⓘ junto a la atribución).
  const [showSources, setShowSources] = useState(false)
  // Pulido 1.0.19 (Entrenar limpio): los fondos Deportivo/Oscuro/
  // Satélite ya no viven como tres chips sobre el mapa; un solo
  // botón «Capas» los despliega y se cierra al elegir.
  const [showLayers, setShowLayers] = useState(false)
  const styleLoadedRef = useRef(false)
  // Paso del respaldo ya usado este montaje: 0 = ninguno, 1 = ya se
  // pasó a Liberty, 2 = ya se pasó a satélite (sin más pasos).
  const fallbackStepRef = useRef(0)
  // Qué variante del fondo deportivo está activa: Mapbox (con token)
  // o Liberty (sin token, o tras el primer paso del respaldo).
  const sportVariantRef = useRef<'mapbox' | 'liberty'>(sportStyleIsMapbox() ? 'mapbox' : 'liberty')
  // Errores de tile con 401/403 acumulados en el fondo deportivo.
  const tileAuthErrorCountRef = useRef(0)
  const tileNetworkErrorCountRef = useRef(0)
  const streetsVisibleRef = useRef(false)
  // Tile confirmado (solo sourcedata con tile): solo esto cancela
  // el watchdog y apaga la pastilla. style.load sin tiles no
  // confirma calles (idle tampoco: ocurre con tiles errored), pero
  // sí extiende la espera Mapbox de 9 s a ~20 s totales.
  const tilesConfirmedRef = useRef(false)
  const styleWaitStartedAtRef = useRef(0)
  const styleWaitExtendedRef = useRef(false)
  // Reintento Mapbox esperando a que Liberty dibuje su primer tile:
  // antes arrancaba a los 1.5 s y competía por el mismo LTE.
  const pendingBackgroundRetryRef = useRef<{ manual: boolean } | null>(null)
  const darkFallbackRef = useRef(false)
  // Reintento de Mapbox en segundo plano: mapa precargado fuera de
  // pantalla (Liberty sigue visible y usable). Hasta 5 intentos
  // automáticos por caída al respaldo; tocar el aviso promueve el
  // ciclo a manual o lo reinicia si ya terminó. Auth (401/403)
  // bloquea el ciclo automático hasta un toque manual.
  const backgroundRetryAttemptsRef = useRef(0)
  const backgroundRetryAuthBlockedRef = useRef(false)
  const backgroundRetryGenerationRef = useRef(0)
  const fallbackNoticeDismissedRef = useRef(false)
  const preserveRetryOnRecreateRef = useRef(false)
  const preloadMapRef = useRef<maplibregl.Map | null>(null)
  const preloadElRef = useRef<HTMLDivElement | null>(null)
  const preloadTimerRef = useRef<number | null>(null)
  const preloadDelayRef = useRef<number | null>(null)
  // Reintento en segundo plano en curso y si fue manual (pastilla
  // «Reintentando Mapbox…» solo en manual; el automático conserva
  // el aviso de respaldo mientras precarga).
  const manualRetryRef = useRef(false)
  const styleTimerRef = useRef<number | null>(null)
  // Timer del aviso de respaldo: guardado en ref para limpiarlo antes
  // de rearmar (si fallbackToNext corre dos veces en <8 s, el primer
  // timer no debe borrar el segundo aviso). Solo se arma para avisos
  // informativos; el aviso de reintento es persistente (sin timer)
  // para que Luis alcance a tocarlo.
  const fallbackNoticeTimerRef = useRef<number | null>(null)
  function setStyleLoadedBoth(v: boolean) {
    styleLoadedRef.current = v
    setStyleLoaded(v)
  }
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
  // Aviso de respaldo. Con persistent=true el aviso se queda visible
  // hasta que el usuario lo cierre con la ✕ o el reintento tenga
  // éxito (retryMapbox lo borra); sin él, se auto-borra a los 8 s.
  // El aviso de reintento es persistente porque a los 8 s Luis no
  // alcanzaba a tocarlo.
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
  function resetTileAuthErrors() {
    tileAuthErrorCountRef.current = 0
    tileNetworkErrorCountRef.current = 0
  }
  function resetBackgroundRetryCycle() {
    backgroundRetryAttemptsRef.current = 0
    backgroundRetryAuthBlockedRef.current = false
  }
  function stopBackgroundRetry() {
    // Invalida callbacks de una precarga anterior: cambiar de fondo,
    // tema o desmontar no debe resucitar el ciclo por un evento tardío.
    backgroundRetryGenerationRef.current += 1
    pendingBackgroundRetryRef.current = null
    if (preloadDelayRef.current !== null) {
      window.clearTimeout(preloadDelayRef.current)
      preloadDelayRef.current = null
    }
    if (preloadTimerRef.current !== null) {
      window.clearTimeout(preloadTimerRef.current)
      preloadTimerRef.current = null
    }
    if (preloadMapRef.current) {
      try { preloadMapRef.current.remove() } catch { /* noop */ }
      preloadMapRef.current = null
    }
    if (preloadElRef.current) {
      preloadElRef.current.remove()
      preloadElRef.current = null
    }
    manualRetryRef.current = false
    setRetryingMapbox(false)
    setMapboxRetryWaiting(false)
  }
  function pauseBackgroundRetryForUnavailable() {
    if (basemapRef.current !== 'sport' || fallbackStepRef.current !== 1) return
    const manual = manualRetryRef.current || pendingBackgroundRetryRef.current?.manual === true
    if (preloadMapRef.current) {
      // El intento ya había arrancado, pero perder conexión/primer
      // plano no debe consumirlo: se cancela y se devuelve el conteo.
      backgroundRetryGenerationRef.current += 1
      if (preloadTimerRef.current !== null) {
        window.clearTimeout(preloadTimerRef.current)
        preloadTimerRef.current = null
      }
      try { preloadMapRef.current.remove() } catch { /* noop */ }
      preloadMapRef.current = null
      if (preloadElRef.current) {
        preloadElRef.current.remove()
        preloadElRef.current = null
      }
      backgroundRetryAttemptsRef.current = Math.max(0, backgroundRetryAttemptsRef.current - 1)
      queueBackgroundRetry(manual)
      return
    }
    if (preloadDelayRef.current !== null) {
      window.clearTimeout(preloadDelayRef.current)
      preloadDelayRef.current = null
      queueBackgroundRetry(manual)
    }
  }
  function backgroundRetryNotice() {
    if (backgroundRetryAuthBlockedRef.current) return 'Mapbox rechazó · Reintentar'
    return backgroundRetryAttemptsRef.current < MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS
      ? 'Respaldo activo · Reintentando Mapbox'
      : 'Respaldo activo · Reintentar Mapbox'
  }
  function showBackgroundRetryNotice() {
    if (!fallbackNoticeDismissedRef.current) showFallbackNotice(backgroundRetryNotice(), true)
  }
  function queueBackgroundRetry(manual: boolean) {
    pendingBackgroundRetryRef.current = {
      manual: manual || pendingBackgroundRetryRef.current?.manual === true,
    }
    manualRetryRef.current = pendingBackgroundRetryRef.current.manual
    if (manualRetryRef.current) {
      setRetryingMapbox(true)
      setMapboxRetryWaiting(true)
    }
  }
  function scheduleNextBackgroundRetry(manual: boolean) {
    if (
      basemapRef.current !== 'sport' ||
      fallbackStepRef.current !== 1 ||
      backgroundRetryAuthBlockedRef.current ||
      backgroundRetryAttemptsRef.current >= MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS
    ) {
      showBackgroundRetryNotice()
      return
    }
    const delay = MAPBOX_BACKGROUND_RETRY_DELAYS_MS[
      Math.min(backgroundRetryAttemptsRef.current - 1, MAPBOX_BACKGROUND_RETRY_DELAYS_MS.length - 1)
    ] ?? 60000
    manualRetryRef.current = manual
    if (manual) {
      setRetryingMapbox(true)
      setMapboxRetryWaiting(true)
    }
    showBackgroundRetryNotice()
    const generation = backgroundRetryGenerationRef.current
    preloadDelayRef.current = window.setTimeout(() => {
      preloadDelayRef.current = null
      if (generation !== backgroundRetryGenerationRef.current) return
      startBackgroundMapboxRetry(manual || manualRetryRef.current)
    }, delay)
  }
  // Precarga Mapbox fuera de pantalla sin tapar Liberty. Si dibuja
  // un tile real, el mapa principal cambia solo a Mapbox; si falla
  // por red/timeout, programa el siguiente intento con pausa mayor.
  // Auth no se reintenta solo: insistir contra 401/403 no arregla
  // token/cuota y solo gasta datos.
  function startBackgroundMapboxRetry(manual: boolean) {
    if (!sportStyleIsMapbox() || basemapRef.current !== 'sport' || fallbackStepRef.current !== 1) return
    if (backgroundRetryAuthBlockedRef.current && !manual) return
    if (preloadMapRef.current || preloadDelayRef.current !== null) {
      // Ya hay intento activo/programado: el toque manual solo lo
      // promueve a visible, no crea otro ni deja un pendiente huérfano.
      if (manual) {
        manualRetryRef.current = true
        setRetryingMapbox(true)
        if (preloadDelayRef.current !== null) setMapboxRetryWaiting(true)
      }
      return
    }
    if (pendingBackgroundRetryRef.current) {
      if (manual) queueBackgroundRetry(true)
      return
    }
    if (backgroundRetryAttemptsRef.current >= MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS) {
      showBackgroundRetryNotice()
      return
    }
    // No competir con Liberty ni gastar intentos sin conexión o con
    // la app oculta: queda pendiente y se reanuda al dibujar Liberty,
    // volver la conexión o regresar a primer plano.
    if (!tilesConfirmedRef.current || !navigator.onLine || document.visibilityState !== 'visible' || !mapVisibleRef.current) {
      queueBackgroundRetry(manual)
      return
    }
    const main = mapRef.current
    const host = containerRef.current?.parentElement
    if (!main || !host) return
    backgroundRetryAttemptsRef.current += 1
    const generation = backgroundRetryGenerationRef.current
    manualRetryRef.current = manual
    if (manual) setRetryingMapbox(true)
    setMapboxRetryWaiting(false)
    const el = document.createElement('div')
    el.setAttribute('aria-hidden', 'true')
    el.style.cssText = 'position:absolute;width:320px;height:320px;left:-10000px;top:0;opacity:0;pointer-events:none;'
    host.appendChild(el)
    preloadElRef.current = el
    let preload: maplibregl.Map
    try {
      const c = main.getCenter()
      preload = new maplibregl.Map({
        container: el,
        style: sportStyleUrl(darkThemeRef.current),
        center: [c.lng, c.lat],
        zoom: main.getZoom(),
        maxZoom: 19,
        attributionControl: false,
        transformRequest: mapboxTransformRequest,
        interactive: false,
      })
    } catch {
      // Falla local al crear la precarga: cuenta como intento y sigue
      // el ciclo con pausa, sin tocar Liberty ni GPS.
      preloadElRef.current = null
      el.remove()
      scheduleNextBackgroundRetry(manual)
      return
    }
    preloadMapRef.current = preload
    let styleReady = false
    let settled = false
    const isCurrent = () => generation === backgroundRetryGenerationRef.current
    const fail = (auth = false) => {
      if (settled || !isCurrent()) return
      settled = true
      const wasManual = manualRetryRef.current
      // Limpia solo esta precarga; no invalida el ciclo que sigue.
      if (preloadTimerRef.current !== null) {
        window.clearTimeout(preloadTimerRef.current)
        preloadTimerRef.current = null
      }
      if (preloadMapRef.current === preload) preloadMapRef.current = null
      try { preload.remove() } catch { /* noop */ }
      if (preloadElRef.current === el) preloadElRef.current = null
      el.remove()
      manualRetryRef.current = false
      setRetryingMapbox(false)
      setMapboxRetryWaiting(false)
      if (basemapRef.current !== 'sport' || fallbackStepRef.current !== 1) return
      sportVariantRef.current = 'liberty'
      setSportIsMapbox(false)
      if (auth) {
        backgroundRetryAuthBlockedRef.current = true
        showBackgroundRetryNotice()
        return
      }
      scheduleNextBackgroundRetry(wasManual)
    }
    const succeed = () => {
      if (settled || !styleReady || !isCurrent()) return
      settled = true
      stopBackgroundRetry()
      // No reiniciar intentos aquí: si el mapa principal vuelve a
      // caer, el mismo incidente sigue contando hasta el tope de 5
      // y no oscila Mapbox↔Liberty sin fin. El contador se limpia
      // cuando el principal confirma un tile Mapbox real.
      if (basemapRef.current !== 'sport' || fallbackStepRef.current !== 1) return
      clearFallbackNotice()
      resetTileAuthErrors()
      fallbackStepRef.current = 0
      sportVariantRef.current = 'mapbox'
      setSportIsMapbox(true)
      setStyleLoadedBoth(false)
      setStreetsVisibleBoth(false)
      try { main.setStyle(sportStyleUrl(darkThemeRef.current)) } catch { /* noop */ }
      armStyleTimeout()
    }
    preload.on('style.load', () => { styleReady = true })
    // Solo un tile real confirma calles: idle/isSourceLoaded también
    // ocurren con todos los tiles errored (MapLibre loaded()).
    preload.on('sourcedata', (e) => {
      if (e.sourceId === 'route' || e.sourceId === 'guide' || e.sourceId === 'draw') return
      if (e.tile) succeed()
    })
    let preloadTileErrors = 0
    preload.on('error', (e) => {
      const ev = e as unknown as { tile?: unknown; error?: { status?: number; message?: string } }
      if (ev.tile) {
        if (ev.error?.status === 401 || ev.error?.status === 403) fail(true)
        else {
          preloadTileErrors += 1
          if (preloadTileErrors >= TILE_NETWORK_ERROR_LIMIT) fail()
        }
        return
      }
      if (ev.error?.status === 401 || ev.error?.status === 403) fail(true)
      else if (ev.error?.status !== undefined || /style|sprite|glyph/i.test(ev.error?.message || '')) fail()
    })
    preloadTimerRef.current = window.setTimeout(() => fail(), MAPBOX_BACKGROUND_RETRY_TIMEOUT_MS)
  }
  /** Motivo del respaldo al fondo siguiente (para el aviso corto):
   *  'timeout' = no dibujó calles en 9 s; 'auth' = Mapbox devolvió
   *  401/403 (token revocado o cuota agotada); 'error' = error real
   *  del estilo, de sus fuentes o demasiados tiles por red. */
  function fallbackToNext(reason: 'timeout' | 'auth' | 'error' = 'error') {
    if (fallbackStepRef.current >= 2) return
    clearStyleTimer()
    resetTileAuthErrors()
    setStyleLoadedBoth(false)
    setStreetsVisibleBoth(false)
    const map = mapRef.current
    if (sportVariantRef.current === 'mapbox' && fallbackStepRef.current === 0) {
      fallbackStepRef.current = 1
      sportVariantRef.current = 'liberty'
      setSportIsMapbox(false)
      // Conservar intentos del incidente: una precarga que ganó y
      // un principal que volvió a caer no estrenan otros 5 intentos.
      fallbackNoticeDismissedRef.current = false
      backgroundRetryAuthBlockedRef.current = reason === 'auth'
      // Aviso honesto y persistente: tocarlo reintenta Mapbox en
      // segundo plano (precarga fuera de pantalla, Liberty visible).
      showFallbackNotice(backgroundRetryNotice(), true)
      if (map) {
        try { map.setStyle(LIBERTY_STYLE_URL) } catch { /* noop */ }
      }
      // Si Liberty tampoco dibuja en 9 s, el temporizador pasa a satélite.
      armStyleTimeout()
      // Mapbox prioritario: hasta 5 reintentos automáticos en segundo
      // plano. Quedan pendientes hasta que Liberty confirme un tile
      // real, para no competir por LTE con el respaldo visible.
      // Auth no entra al ciclo automático.
      if (reason !== 'auth') startBackgroundMapboxRetry(false)
      return
    }
    stopBackgroundRetry()
    resetBackgroundRetryCycle()
    fallbackStepRef.current = 2
    setSportIsMapbox(false)
    showFallbackNotice('Respaldo: satélite')
    setBasemap(SPORT_FALLBACK)
    // No se persiste: fue caída automática, al remontar vuelve Deportivo/Mapbox principal.
    if (map) {
      try { map.setStyle(styleFor(SPORT_FALLBACK, darkThemeRef.current)) } catch { /* noop */ }
    }
    // Si el satélite tampoco dibuja, no dejar la pastilla para siempre.
    styleTimerRef.current = window.setTimeout(() => {
      setStyleLoadedBoth(true)
      setStreetsVisibleBoth(true)
    }, STYLE_LOAD_TIMEOUT_MS)
  }
  function scheduleStyleTimeout(delayMs: number) {
    clearStyleTimer()
    styleTimerRef.current = window.setTimeout(() => {
      if (tilesConfirmedRef.current) return
      if (
        basemapRef.current === 'sport' &&
        fallbackStepRef.current < 2 &&
        (!navigator.onLine || document.visibilityState !== 'visible' || !mapVisibleRef.current)
      ) {
        // Sin conexión/primer plano/visibilidad no se castiga al
        // fondo actual ni se borra el pendiente Mapbox: se rearma.
        scheduleStyleTimeout(STYLE_LOAD_TIMEOUT_MS)
        return
      }
      if (basemapRef.current === 'dark' && sportStyleIsMapbox() && !darkFallbackRef.current) {
        // Oscuro manual Mapbox sin tiles: cae a Esri oscuro con aviso,
        // no queda ciruela vacío. No se persiste la elección manual.
        darkFallbackRef.current = true
        setStyleLoadedBoth(false)
        setStreetsVisibleBoth(false)
        showFallbackNotice('Oscuro de respaldo activo')
        const map = mapRef.current
        if (map) {
          try { map.setStyle(darkFallbackStyle()) } catch { /* noop */ }
        }
        armStyleTimeout()
        return
      }
      if (basemapRef.current !== 'sport') {
        setStyleLoadedBoth(true)
        setStreetsVisibleBoth(true)
        return
      }
      if (fallbackStepRef.current < 2) fallbackToNext('timeout')
      else {
        setStyleLoadedBoth(true)
        setStreetsVisibleBoth(true)
      }
    }, Math.max(0, delayMs))
  }
  function armStyleTimeout() {
    styleWaitStartedAtRef.current = Date.now()
    styleWaitExtendedRef.current = false
    scheduleStyleTimeout(STYLE_LOAD_TIMEOUT_MS)
  }
  // style.load prueba que Mapbox responde, no que haya calles: se
  // extiende el watchdog hasta ~20 s totales y el primer tile real
  // sigue siendo lo único que lo cancela. Liberty/satélite no se
  // extienden: su respaldo debe llegar en 9 s.
  function extendStyleWaitAfterStyleLoad() {
    if (tilesConfirmedRef.current || styleWaitExtendedRef.current || styleTimerRef.current === null) return
    const waitingMapbox =
      (basemapRef.current === 'sport' && sportVariantRef.current === 'mapbox') ||
      (basemapRef.current === 'dark' && sportStyleIsMapbox() && !darkFallbackRef.current)
    if (!waitingMapbox) return
    styleWaitExtendedRef.current = true
    const elapsed = Date.now() - styleWaitStartedAtRef.current
    scheduleStyleTimeout(STYLE_LOADED_TILE_TIMEOUT_MS - elapsed)
  }
  // Reintento MANUAL de Mapbox (tocar el aviso o «Deportivo»):
  // precarga fuera de pantalla; Liberty sigue visible y usable, con
  // pastilla «Reintentando Mapbox…». Si ya hay ciclo activo lo
  // promueve a manual; si terminó o estaba bloqueado por auth, lo
  // reinicia. Desde satélite vuelve primero a Liberty visible.
  // Sin token, el deportivo es Liberty y se recarga directo.
  function retryMapbox() {
    fallbackNoticeDismissedRef.current = false
    clearFallbackNotice()
    resetTileAuthErrors()
    if (!sportStyleIsMapbox()) {
      stopBackgroundRetry()
      resetBackgroundRetryCycle()
      fallbackStepRef.current = 0
      sportVariantRef.current = 'liberty'
      setSportIsMapbox(false)
      setStyleLoadedBoth(false)
      setStreetsVisibleBoth(false)
      const map = mapRef.current
      if (map) {
        try { map.setStyle(LIBERTY_STYLE_URL) } catch { /* noop */ }
      }
      armStyleTimeout()
      return
    }
    if (fallbackStepRef.current >= 2) {
      stopBackgroundRetry()
      resetBackgroundRetryCycle()
      fallbackStepRef.current = 1
      sportVariantRef.current = 'liberty'
      setSportIsMapbox(false)
      setStyleLoadedBoth(false)
      setStreetsVisibleBoth(false)
      const map = mapRef.current
      if (map) {
        try { map.setStyle(LIBERTY_STYLE_URL) } catch { /* noop */ }
      }
      armStyleTimeout()
    } else if (
      !preloadMapRef.current &&
      preloadDelayRef.current === null &&
      !pendingBackgroundRetryRef.current &&
      (backgroundRetryAuthBlockedRef.current ||
        backgroundRetryAttemptsRef.current >= MAPBOX_BACKGROUND_RETRY_MAX_ATTEMPTS ||
        backgroundRetryAttemptsRef.current > 0)
    ) {
      resetBackgroundRetryCycle()
    }
    startBackgroundMapboxRetry(true)
  }
  // Tocar el aviso: en deportivo con respaldo (paso 1, o tras
  // expirar un reintento manual) reintenta Mapbox. En satélite
  // (paso 2) el aviso no promete reintento y tocarlo SOLO lo
  // cierra; el reintento desde satélite es el chip «Deportivo»
  // (ver switchBasemap). Antes la guarda era solo por fondo; ahora
  // el paso 2 cierra aunque el fondo no se haya actualizado.
  function onFallbackNoticeTap() {
    if (fallbackStepRef.current >= 2 || basemapRef.current !== 'sport') {
      clearFallbackNotice()
      return
    }
    if (fallbackStepRef.current > 0) {
      retryMapbox()
      return
    }
    clearFallbackNotice()
  }
  // Puntos actuales para re-dibujar la ruta cuando cambia el estilo
  // (setStyle borra las capas propias: hay que volver a ponerlas).
  const pointsRef = useRef<MapPoint[] | undefined>(points)
  pointsRef.current = points
  const guideRef = useRef<MapPoint[] | undefined>(guidePoints)
  guideRef.current = guidePoints
  const drawRef = useRef<MapPoint[] | undefined>(drawPoints)
  drawRef.current = drawPoints
  const onMapClickRef = useRef(onMapClick)
  onMapClickRef.current = onMapClick

  useEffect(() => {
    const goOnline = () => {
      setOnline(true)
      if (basemapRef.current === 'sport' && fallbackStepRef.current === 1 && !tilesConfirmedRef.current) {
        scheduleStyleTimeout(STYLE_LOAD_TIMEOUT_MS)
      }
      const pending = pendingBackgroundRetryRef.current
      if (pending && tilesConfirmedRef.current && document.visibilityState === 'visible' && mapVisibleRef.current) {
        pendingBackgroundRetryRef.current = null
        startBackgroundMapboxRetry(pending.manual)
      }
    }
    const goOffline = () => {
      setOnline(false)
      pauseBackgroundRetryForUnavailable()
    }
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const applyVisibility = (visible: boolean) => {
      const wasVisible = mapVisibleRef.current
      mapVisibleRef.current = visible
      if (!visible) {
        pauseBackgroundRetryForUnavailable()
        return
      }
      if (wasVisible) return
      if (basemapRef.current === 'sport' && fallbackStepRef.current === 1 && !tilesConfirmedRef.current) {
        scheduleStyleTimeout(STYLE_LOAD_TIMEOUT_MS)
      }
      const pending = pendingBackgroundRetryRef.current
      if (pending && tilesConfirmedRef.current && navigator.onLine && document.visibilityState === 'visible') {
        pendingBackgroundRetryRef.current = null
        startBackgroundMapboxRetry(pending.manual || manualRetryRef.current)
      }
    }
    const rect = el.getBoundingClientRect()
    applyVisibility(rect.width > 0 && rect.height > 0)
    if (typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => applyVisibility(entries.some((e) => e.isIntersecting && e.intersectionRatio > 0)),
      { threshold: 0.01 },
    )
    io.observe(el)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Crear el mapa una sola vez (o de nuevo si se fuerza con mapKey
  // tras una pérdida de contexto WebGL que no se restauró sola).
  useEffect(() => {
    const el = containerRef.current
    if (!el || mapRef.current) return
    let map: maplibregl.Map
    try {
      map = new maplibregl.Map({
        container: el,
        style: basemapRef.current === 'sport' && fallbackStepRef.current === 1 ? LIBERTY_STYLE_URL : styleFor(basemapRef.current, darkThemeRef.current),
        center: [center.lng, center.lat],
        zoom,
        pitch: 0,
        bearing: 0,
        maxPitch: 60,
        // El vector llega hasta zoom 14 y se sigue dibujando por
        // sobrezoom hasta 19 sin quedarse en blanco (verificado en
        // Isla Mujeres a 16, 18 y 19).
        maxZoom: 19,
        attributionControl: { compact: true },
        // Reescribe las URLs mapbox:// del estilo Streets v12 a
        // api.mapbox.com con el token (ver lib/mapStyle.ts). Sin esto
        // el mapa Mapbox sale en blanco. Liberty, Esri y los tiles
        // propios pasan tal cual.
        transformRequest: mapboxTransformRequest,
        dragRotate: true,
        touchPitch: true,
        touchZoomRotate: true,
      })
    } catch {
      // No se pudo crear el mapa: si este dispositivo ni siquiera
      // tiene WebGL, mensaje permanente; si no, puede ser un contexto
      // perdido transitorio y se reintenta una vez al segundo.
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
    // Estilo cargado: se apaga la pastilla «Cargando calles…» y se
    // aplica la identidad PULSO según tema (Deportivo claro/oscuro;
    // Oscuro manual siempre ciruela). También se dispara al cambiar
    // de fondo o de tema con setStyle.
    map.on('style.load', () => {
      // No cancela el watchdog ni confirma calles. Si es Mapbox,
      // extiende la espera hasta ~20 s totales: el estilo llegó y
      // solo faltan tiles en LTE.
      extendStyleWaitAfterStyleLoad()
      resetTileAuthErrors()
      setStyleLoadedBoth(true)
      // La pastilla sigue hasta el primer tile real (sourcedata).
      if (basemapRef.current === 'sport') {
        applyPulsoPaint(map, sportVariantRef.current, darkThemeRef.current)
      } else if (basemapRef.current === 'dark') {
        applyPulsoPaint(map, sportStyleIsMapbox() ? 'mapbox' : 'liberty', true)
      }
    })
    // Calles dibujables antes de que todo el estilo termine: un tile
    // cargado o la fuente en reposo apaga la pastilla y cuenta como
    // éxito para el respaldo (si ya hay calles, no se cae a Liberty
    // solo porque un glifo tarde). Las fuentes propias no cuentan.
    map.on('sourcedata', (e) => {
      if (e.sourceId === 'route' || e.sourceId === 'guide' || e.sourceId === 'draw') return
      if (e.tile) {
        resetTileAuthErrors()
        if (basemapRef.current === 'sport' && sportVariantRef.current === 'mapbox' && fallbackStepRef.current === 0) {
          resetBackgroundRetryCycle()
        }
        tilesConfirmedRef.current = true
        clearStyleTimer()
        setStreetsVisibleBoth(true)
        setStyleLoadedBoth(true)
        // Liberty ya dibuja: ahora sí puede reintentar Mapbox en
        // segundo plano sin robarle ancho de banda al respaldo.
        const pending = pendingBackgroundRetryRef.current
        if (pending && basemapRef.current === 'sport' && fallbackStepRef.current === 1) {
          pendingBackgroundRetryRef.current = null
          preloadDelayRef.current = window.setTimeout(() => {
            preloadDelayRef.current = null
            startBackgroundMapboxRetry(pending.manual || manualRetryRef.current)
          }, 400)
        }
      }
    })
    // Errores: 401/403 de tile cuentan siempre (token/cuota); los de
    // red cuentan antes de dibujar calles (seis acumulados pasan al
    // respaldo sin esperar los 9 s). Error real de estilo/fuentes
    // avanza un paso en la cadena. El GPS vive fuera y no se toca.
    map.on('error', (e) => {
      if (basemapRef.current === 'dark' && sportStyleIsMapbox() && !darkFallbackRef.current) {
        const ev = e as unknown as { tile?: unknown; error?: { status?: number; message?: string } }
        const authTile = !!ev.tile && (ev.error?.status === 401 || ev.error?.status === 403)
        const styleError = !ev.tile && (ev.error?.status !== undefined || /style|sprite|glyph/i.test(ev.error?.message || ''))
        if (authTile || styleError) {
          darkFallbackRef.current = true
          clearStyleTimer()
          setStyleLoadedBoth(false)
          setStreetsVisibleBoth(false)
          showFallbackNotice('Oscuro de respaldo activo')
          try { map.setStyle(darkFallbackStyle()) } catch { /* noop */ }
          armStyleTimeout()
        }
        return
      }
      if (basemapRef.current !== 'sport' || fallbackStepRef.current >= 2) return
      const ev = e as unknown as { tile?: unknown; error?: { status?: number; message?: string } }
      if (ev.tile) {
        if (ev.error?.status === 401 || ev.error?.status === 403) {
          tileAuthErrorCountRef.current += 1
          if (tileAuthErrorCountRef.current >= TILE_AUTH_ERROR_LIMIT) fallbackToNext('auth')
        } else if (!tilesConfirmedRef.current) {
          tileNetworkErrorCountRef.current += 1
          if (tileNetworkErrorCountRef.current >= TILE_NETWORK_ERROR_LIMIT) fallbackToNext('error')
        }
        return
      }
      const msg = ev.error?.message || ''
      if (ev.error?.status === 401 || ev.error?.status === 403) {
        fallbackToNext('auth')
      } else if (ev.error?.status !== undefined || /style|sprite|glyph/i.test(msg)) {
        fallbackToNext('error')
      }
    })
    // Instancia nueva (montaje o recreación WebGL): ninguna
    // confirmación de tiles se hereda del mapa anterior.
    setStyleLoadedBoth(false)
    setStreetsVisibleBoth(false)
    resetTileAuthErrors()
    armStyleTimeout()
    // Pérdida de contexto WebGL (apagar/encender la pantalla en
    // Android): preventDefault() permite que el navegador lo restaure;
    // mientras, solo se muestra "Recuperando el mapa…", sin tirar el
    // mensaje de "no soporta 3D" ni tocar la grabación (el GPS vive
    // en GpsTracker, fuera de este componente).
    map.on('webglcontextlost', (e) => {
      // preventDefault() permite que el navegador restaure el
      // contexto; en los tipos de MapLibre viene en originalEvent.
      const ev = e as unknown as { preventDefault?: () => void; originalEvent?: { preventDefault?: () => void } }
      try { ev.preventDefault?.(); ev.originalEvent?.preventDefault?.() } catch { /* noop */ }
      contextLostRef.current = true
      setContextLost(true)
    })
    map.on('webglcontextrestored', () => {
      contextLostRef.current = false
      setContextLost(false)
      try { map.resize() } catch { /* noop */ }
    })
    // Si el usuario arrastra el mapa, se suelta el seguimiento en vivo
    // (no tiene sentido pelear con su dedo): sale "📍 Seguirme" para
    // volver a centrarte. El mapa sigue dibujando la ruta y el marcador
    // "Estás aquí" aunque no te siga.
    map.on('dragstart', () => setFollowingBoth(false))
    // Brújula: el bearing real del mapa (gesto, easeTo, seguir rumbo).
    map.on('rotate', () => setBearing(map.getBearing()))
    // Modo dibujo (Explorar › Crear ruta): tocar el mapa añade un
    // punto a la ruta. El callback vive en un ref para no recrear
    // el mapa al cambiar; sin onMapClick no hace nada. MapLibre no
    // dispara 'click' tras arrastrar, así que mover el mapa no
    // añade puntos sin querer.
    map.on('click', (e) => {
      onMapClickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng })
    })
    // Capas propias (ruta rosa PULSO con borde blanco + guía lila):
    // setStyle las borra, así que se vuelven a poner en cada carga
    // de estilo.
    const addRouteLayers = () => {
      if (!map.getSource('route')) {
        map.addSource('route', { type: 'geojson', data: routeGeo([]) })
        map.addLayer({ id: 'route-casing', type: 'line', source: 'route', paint: { 'line-color': ROUTE_CASING_COLOR, 'line-width': ROUTE_CASING_WIDTH, 'line-opacity': 0.95 } })
        map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': ROUTE_COLOR, 'line-width': ROUTE_WIDTH, 'line-opacity': 1 } })
      }
      if (!map.getSource('guide')) {
        map.addSource('guide', { type: 'geojson', data: routeGeo([]) })
        map.addLayer({ id: 'guide', type: 'line', source: 'guide', paint: { 'line-color': GUIDE_COLOR, 'line-width': GUIDE_WIDTH, 'line-dasharray': [2, 2], 'line-opacity': 0.95 } })
      }
      // Ruta dibujada: rosa PULSO punteada (distinta de la guía lila
      // y de la ruta grabada sólida).
      if (!map.getSource('draw')) {
        map.addSource('draw', { type: 'geojson', data: routeGeo([]) })
        map.addLayer({ id: 'draw-casing', type: 'line', source: 'draw', paint: { 'line-color': ROUTE_CASING_COLOR, 'line-width': ROUTE_CASING_WIDTH, 'line-opacity': 0.95 } })
        map.addLayer({ id: 'draw', type: 'line', source: 'draw', paint: { 'line-color': ROUTE_COLOR, 'line-width': ROUTE_WIDTH, 'line-dasharray': [2, 2], 'line-opacity': 1 } })
      }
      const dw = drawRef.current
      const dsrc = map.getSource('draw') as maplibregl.GeoJSONSource | undefined
      if (dsrc) dsrc.setData(routeGeo(dw && dw.length >= 2 ? dw : []))
      const pts = pointsRef.current
      const src = map.getSource('route') as maplibregl.GeoJSONSource | undefined
      if (src) src.setData(routeGeo(pts && pts.length >= 2 ? pts : []))
      const gd = guideRef.current
      const gsrc = map.getSource('guide') as maplibregl.GeoJSONSource | undefined
      if (gsrc) gsrc.setData(routeGeo(gd && gd.length >= 2 ? gd : []))
    }
    map.on('load', addRouteLayers)
    map.on('style.load', addRouteLayers)
    mapRef.current = map
    // Entrenar se oculta con CSS al cambiar de pestaña (display:none):
    // el mapa nace con tamaño 0. Al volver a tener tamaño, se corrige.
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) map.resize()
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      clearStyleTimer()
      if (preserveRetryOnRecreateRef.current) {
        // Recreación interna por WebGL: el pendiente Mapbox y su
        // aviso sobreviven; Liberty nuevo reanuda al dibujar tile.
        preserveRetryOnRecreateRef.current = false
      } else {
        stopBackgroundRetry()
        clearFallbackNotice()
      }
      map.remove()
      mapRef.current = null
      markersRef.current = []
      fittedRef.current = ''
    }
    // Al montar y al forzar recreación (mapKey): el centro inicial no
    // se re-aplica después salvo al recrear.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapKey])

  // Deportivo sigue el tema de la app: al alternar luna/sol se
  // recarga solo el estilo (Streets ↔ Dark, o Liberty recoloreado
  // si está en respaldo) sin recrear el mapa ni tocar ruta/GPS.
  // Oscuro manual ya es Dark siempre; Satélite no cambia.
  const prevDarkThemeRef = useRef(darkTheme)
  useEffect(() => {
    if (prevDarkThemeRef.current === darkTheme) return
    prevDarkThemeRef.current = darkTheme
    const map = mapRef.current
    if (!map || basemapRef.current !== 'sport') return
    const authBlocked = backgroundRetryAuthBlockedRef.current
    stopBackgroundRetry()
    resetBackgroundRetryCycle()
    fallbackNoticeDismissedRef.current = false
    backgroundRetryAuthBlockedRef.current = authBlocked
    resetTileAuthErrors()
    setStyleLoadedBoth(false)
    setStreetsVisibleBoth(false)
    if (fallbackStepRef.current === 1) {
      // En respaldo: Liberty recoloreado al nuevo tema y ciclo Mapbox
      // nuevo para ese tema, pendiente hasta que Liberty dibuje.
      try { map.setStyle(LIBERTY_STYLE_URL) } catch { /* noop */ }
      if (!authBlocked) startBackgroundMapboxRetry(false)
    } else {
      fallbackStepRef.current = 0
      sportVariantRef.current = sportStyleIsMapbox() ? 'mapbox' : 'liberty'
      setSportIsMapbox(sportStyleIsMapbox())
      try { map.setStyle(sportStyleUrl(darkTheme)) } catch { /* noop */ }
    }
    armStyleTimeout()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [darkTheme])

  // Al volver a primer plano (encender la pantalla, volver a la app):
  // el mapa puede haber perdido su tamaño o su contexto WebGL.
  // resize() basta en el caso normal; si el contexto se perdió y no
  // se restauró solo, se recrea el mapa entero con la ruta y la
  // posición actuales (pointsRef/guideRef siempre están al día), sin
  // tocar la grabación GPS, que vive fuera de este componente.
  // Sin @capacitor/app instalado: visibilitychange + focus cubren el
  // regreso a primer plano en la WebView de Android.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') {
        pauseBackgroundRetryForUnavailable()
        return
      }
      const map = mapRef.current
      if (map) {
        try { map.resize() } catch { /* noop */ }
      }
      if (contextLostRef.current) {
        contextLostRef.current = false
        setContextLost(false)
        preserveRetryOnRecreateRef.current =
          basemapRef.current === 'sport' &&
          fallbackStepRef.current === 1 &&
          pendingBackgroundRetryRef.current !== null
        setMapKey((k) => k + 1)
        return
      }
      if (basemapRef.current === 'sport' && fallbackStepRef.current === 1 && !tilesConfirmedRef.current) {
        scheduleStyleTimeout(STYLE_LOAD_TIMEOUT_MS)
      }
      const pending = pendingBackgroundRetryRef.current
      if (pending && tilesConfirmedRef.current && navigator.onLine && mapVisibleRef.current) {
        pendingBackgroundRetryRef.current = null
        startBackgroundMapboxRetry(pending.manual)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('pageshow', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('pageshow', onVisible)
    }
  }, [])

  // Ruta grabada + guía: se actualizan sin recrear el mapa. Con
  // seguimiento activo, el mapa sigue la última posición (la
  // grabación en vivo) en cada fix: el mapa se mueve contigo y la
  // ruta se dibuja en tiempo real. Si el estilo aún no cargó (sin
  // fuente 'route'), el centrado se hace igual: antes el efecto
  // salía antes de tiempo y el mapa no se movía hasta el siguiente
  // cambio de puntos.
  const prevPointsLenRef = useRef(0)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    // Nueva grabación (puntos de 0 a >0): se retoma el seguimiento.
    if (prevPointsLenRef.current === 0 && points && points.length > 0) setFollowingBoth(true)
    prevPointsLenRef.current = points ? points.length : 0
    if (map.getSource('route')) {
      const src = map.getSource('route') as maplibregl.GeoJSONSource
      src.setData(routeGeo(points && points.length >= 2 ? points : []))
    }
    if (map.getSource('guide')) {
      const guide = map.getSource('guide') as maplibregl.GeoJSONSource
      guide.setData(routeGeo(guidePoints && guidePoints.length >= 2 ? guidePoints : []))
    }
    if (map.getSource('draw')) {
      const draw = map.getSource('draw') as maplibregl.GeoJSONSource
      draw.setData(routeGeo(drawPoints && drawPoints.length >= 2 ? drawPoints : []))
    }
    if (followingRef.current && points && points.length > 0) {
      map.easeTo({ center: [points[points.length - 1].lng, points[points.length - 1].lat], duration: 400 })
    } else if ((!points || points.length === 0) && guidePoints && guidePoints.length >= 2) {
      // Solo al inicio (sin puntos grabados aún): encuadrar la guía.
      // Si el usuario soltó el seguimiento, NO se reencuadra en cada
      // fix: eso le quitaría el mapa de las manos.
      const lngs = guidePoints.map((p) => p.lng)
      const lats = guidePoints.map((p) => p.lat)
      map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 30, maxZoom: Math.max(15, zoomRef.current), duration: 400 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, guidePoints, drawPoints, follow])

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
    map.easeTo({ center: [f.lng, f.lat], zoom: 16, duration: 600 })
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
    if (map && target) map.easeTo({ center: [target.lng, target.lat], zoom, duration: 500 })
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
      if (list.length === 1) map.easeTo({ center: [list[0].lng, list[0].lat], zoom: Math.max(zoomRef.current, 15), duration: 400 })
      else map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 30, maxZoom: Math.max(15, zoomRef.current), duration: 400 })
    }
  }, [markers, mapKey])

  // 3D: inclinar a 55° y girar. Volver a 2D endereza (pitch 0, bearing 0).
  function toggle3d() {
    const map = mapRef.current
    if (!map) return
    const next = !is3d
    setIs3d(next)
    map.easeTo({ pitch: next ? 55 : 0, bearing: next ? map.getBearing() : 0, duration: 600 })
  }
  // Volver al norte: la brújula endereza el mapa (bearing 0, sin
  // tocar la inclinación) y apaga el seguimiento de rumbo (spec
  // §3): tocarla es decir «ya no me sigas girando».
  function resetNorth() {
    const map = mapRef.current
    setHeadingFollow(false)
    if (!map) return
    map.easeTo({ bearing: 0, duration: 400 })
  }
  function zoomBy(delta: number) {
    const map = mapRef.current
    if (!map) return
    map.zoomTo(map.getZoom() + delta, { duration: 300 })
  }
  // Centrar en mi posición (B2): con puntos grabados, el último; sin
  // ellos, la posición conocida (userPosition). Vuelve a activar el
  // seguimiento en vivo.
  function locateMe() {
    const map = mapRef.current
    const last = points && points.length > 0 ? points[points.length - 1] : userPosition ?? null
    if (!map || !last) return
    setFollowingBoth(true)
    map.easeTo({ center: [last.lng, last.lat], zoom: 16, duration: 600 })
  }

  // Cambiar fondo Deportivo / Oscuro / Satélite: se guarda la elección.
  // Al pasar al deportivo se reinicia el respaldo en cadena (un solo
  // intento por paso y por montaje, pero elegirlo a mano tras un fallo
  // vuelve a intentarlo) y se arma el temporizador de respaldo por si
  // el estilo no carga; al salir de él se desarma.
  function switchBasemap(next: Basemap) {
    // Tocar «Deportivo» ya seleccionado reintenta Mapbox en segundo
    // plano cuando hubo respaldo (paso > 0). Sin respaldo no hace nada.
    if (next === basemap) {
      if (next === 'sport' && fallbackStepRef.current > 0) retryMapbox()
      return
    }
    if (next === 'sport' && fallbackStepRef.current >= 2) {
      // Satélite automático → Deportivo: primero Liberty visible y
      // Mapbox precargado detrás, no Mapbox directo en primer plano.
      darkFallbackRef.current = false
      setBasemap(next)
      basemapRef.current = next
      try { localStorage.setItem(BASEMAP_KEY, next) } catch { /* sin localStorage */ }
      retryMapbox()
      return
    }
    stopBackgroundRetry()
    resetBackgroundRetryCycle()
    fallbackNoticeDismissedRef.current = false
    darkFallbackRef.current = false
    clearFallbackNotice()
    setBasemap(next)
    try { localStorage.setItem(BASEMAP_KEY, next) } catch { /* sin localStorage */ }
    resetTileAuthErrors()
    setSportIsMapbox(next === 'sport' ? sportStyleIsMapbox() : false)
    setStyleLoadedBoth(false)
    setStreetsVisibleBoth(false)
    const map = mapRef.current
    if (map) {
      try { map.setStyle(styleFor(next, darkThemeRef.current)) } catch { /* noop */ }
    }
    if (next === 'sport') {
      fallbackStepRef.current = 0
      sportVariantRef.current = sportStyleIsMapbox() ? 'mapbox' : 'liberty'
    }
    armStyleTimeout()
  }

  if (webglFailed) {
    return (
      <div className={`bg-night p-4 text-center text-sm text-white/80 ${immersive ? 'h-full' : 'rounded-2xl'}`} style={immersive ? undefined : { height }}>
        Tu navegador no soporta el mapa 3D, pero tu ruta se sigue grabando con GPS igual.
      </div>
    )
  }

  // Botón «Seguirme» visible: la fila de atribución Mapbox sube para
  // no taparlo (ver JSX abajo).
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
      <div data-pulso-basemap={basemap} className={`pulso-map relative w-full overflow-hidden ${immersive ? 'min-h-0 flex-1' : 'rounded-2xl border border-night/20 shadow-md shadow-night/20'}`} style={immersive ? undefined : { height }}>
        <div ref={containerRef} className="h-full w-full" />
        {contextLost && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-night/80 p-4 text-center text-sm font-semibold text-white">
            🔄 Recuperando el mapa… tu ruta se sigue grabando con GPS.
          </div>
        )}
        {/* Carga de calles: pastilla pequeña NO bloqueante a la
            derecha de Capas. Controles, brújula y atribución sólidos
            y tocables; se apaga con el primer tile real. */}
        {online && !streetsVisible && !webglFailed && (
          <div role="status" className="pulso-map-loading-pill absolute left-[104px] top-2 z-20 flex items-center gap-2 rounded-full bg-base-100 px-3 py-1.5 shadow-lg">
            <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-base-300 border-t-primary motion-reduce:animate-none" />
            <span className="text-[11px] font-bold text-base-content">Cargando calles…</span>
          </div>
        )}
        {/* Aviso de respaldo: textos cortos de una línea a 320 px
            (ver fallbackToNext) y con ancho máximo; sube a
            bottom-[7rem] cuando «Seguirme» está visible y a
            bottom-[4.5rem] en el caso normal (antes en bottom-2 y
            bottom-12 el aviso de dos líneas tapaba la fila de
            atribución), y a bottom-[14rem] con la tarjeta de
            estadísticas flotando (por encima de la fila de
            atribución, que está a bottom-[11rem]). Dos acciones
            separadas: el cuerpo reintenta Mapbox y la ✕ aparte solo
            cierra el aviso (antes la ✕ iba dentro del botón de
            reintento y prometía cerrar lo que en realidad
            reintentaba). */}
        {fallbackNotice && !retryingMapbox && (
          <div
            className={`absolute left-1/2 z-30 flex w-max max-w-[min(300px,calc(100%-1rem))] -translate-x-1/2 items-center gap-0.5 rounded-full bg-night/90 py-0.5 pl-3 pr-0.5 shadow-lg ${statsCardFloating ? 'bottom-[14rem]' : showFollowBtn ? 'bottom-[7rem]' : 'bottom-[4.5rem]'}`}>
            <button type="button" onClick={onFallbackNoticeTap}
              className="flex min-h-11 min-w-0 items-center whitespace-nowrap text-center text-[11px] font-bold text-white">
              {fallbackNotice}
            </button>
            <button type="button" aria-label="Cerrar aviso"
              onClick={(e) => { e.stopPropagation(); fallbackNoticeDismissedRef.current = true; clearFallbackNotice() }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-black text-white">
              ✕
            </button>
          </div>
        )}
        {/* Pastilla de reintento manual de Mapbox: el reintento corre
            en segundo plano con Liberty visible y sin ella parecía que
            tocar el aviso no hacía nada. Ocupa el mismo hueco del
            aviso (misma posición bottom, por encima de la fila de
            atribución) y se quita sola al cargar Mapbox, al expirar
            el reintento o al cambiar de fondo. */}
        {retryingMapbox && (
          <div role="status"
            className={`absolute left-1/2 z-30 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-night/90 px-3 py-1.5 shadow-lg ${statsCardFloating ? 'bottom-[14rem]' : showFollowBtn ? 'bottom-[7rem]' : 'bottom-[4.5rem]'}`}>
            <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none" />
            <span className="text-[11px] font-bold text-white">{mapboxRetryWaiting ? 'Mapbox en espera…' : 'Reintentando Mapbox…'}</span>
          </div>
        )}
        {/* Fondo del mapa tras el botón «Capas» (pulido 1.0.19).
            En inmersivo toda la columna baja con
            .pulso-map-controls-top, por debajo de la pastilla
            flotante de Sesiones/Rutas. */}
        <div className="pulso-map-controls-top pulso-map-controls-left absolute left-2 top-2 z-10 flex flex-col items-start gap-1.5">
          {/* Pulido 1.0.19: un solo botón compacto «Capas» en vez de
              los tres chips de fondo + el aviso 3D sobre el mapa
              (Entrenar limpio, maqueta aprobada). Al tocarlo se
              despliegan Deportivo/Oscuro/Satélite y se cierra al
              elegir; tocar Deportivo ya elegido sigue reintentando
              Mapbox tras un respaldo, como antes. */}
          <button type="button" onClick={() => setShowLayers((v) => !v)}
            aria-label="Capas del mapa" aria-expanded={showLayers}
            className="flex h-11 items-center gap-1.5 rounded-full bg-base-100/95 px-3.5 text-xs font-black text-base-content shadow-lg">
            <span aria-hidden="true">🗂️</span> Capas
          </button>
          {showLayers && (
            <div className="flex flex-col items-start gap-1.5" role="group" aria-label="Fondo del mapa">
              <button type="button" onClick={() => { switchBasemap('sport'); setShowLayers(false) }} aria-label="Mapa deportivo" aria-pressed={basemap === 'sport'}
                className={`flex min-h-11 items-center rounded-full px-3.5 text-xs font-black shadow-lg ${basemap === 'sport' ? 'bg-pulso text-night' : 'bg-base-100/95 text-base-content'}`}>
                🏃 Deportivo
              </button>
              <button type="button" onClick={() => { switchBasemap('dark'); setShowLayers(false) }} aria-label="Mapa oscuro" aria-pressed={basemap === 'dark'}
                className={`flex min-h-11 items-center rounded-full px-3.5 text-xs font-black shadow-lg ${basemap === 'dark' ? 'bg-pulso text-night' : 'bg-base-100/95 text-base-content'}`}>
                🌙 Oscuro
              </button>
              <button type="button" onClick={() => { switchBasemap('satellite'); setShowLayers(false) }} aria-label="Mapa satélite" aria-pressed={basemap === 'satellite'}
                className={`flex min-h-11 items-center rounded-full px-3.5 text-xs font-black shadow-lg ${basemap === 'satellite' ? 'bg-pulso text-night' : 'bg-base-100/95 text-base-content'}`}>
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
        {/* Atribución Mapbox: el logo de Mapbox y el enlace
            «Improve this map» solo se muestran con el fondo deportivo
            Mapbox, junto a la atribución de MapLibre (abajo a la
            derecha, encima de ella, sin tapar controles ni la hoja).
            El botón ⓘ de fuentes vive ahora en la columna de la
            derecha, debajo de Ubicación. Con la tarjeta de
            estadísticas flotando (grabando + hoja contraída,
            ~95-110 px a bottom-12), la fila sube a bottom-[11rem]
            para quedar visible sin taparla. */}
        <div className={`absolute right-2 z-10 flex items-end gap-1.5 ${statsCardFloating ? 'bottom-[11rem]' : showFollowBtn ? 'bottom-[4.5rem]' : 'bottom-8'}`}>
          {((basemap === 'sport' && sportIsMapbox) || (basemap === 'dark' && sportStyleIsMapbox())) && (
            <span className="pulso-mapbox-badge flex items-center gap-1.5 rounded-full px-2 py-2 text-[10px] font-bold shadow-lg">
              {/* Wordmark oficial de Mapbox (icono + texto): paths
                  literales de mapbox-gl-js (mapbox-gl.css,
                  .mapboxgl-ctrl-logo, api.mapbox.com), versión
                  v2.2.0. OJO: la v3.33.0 trae los dos arcos corruptos
                  (un '0' de más: '0 0013.13' y '0 000-4.16'), que un
                  parser SVG estricto rechaza y deja el logo roto; la
                  v2.2.0 trae las formas válidas ('0 013.13' y
                  '0 00-4.16'), misma geometría. Relleno #0E1012: la
                  guía de marca pide el logo negro sobre fondo claro
                  (el blanco del CSS es para ir sobre el mapa). Sin el
                  halo del CSS: sobre la pastilla marfil no hace falta.
                  fillRule evenodd: los contadores de las letras y el
                  calado del pin lo exigen. Verificado por render. */}
              <a href="https://www.mapbox.com/" target="_blank" rel="noreferrer" aria-label="Mapbox" className="flex items-center">
                <svg width="46" height="12" viewBox="0 0 88 23" fill="#0E1012" fillRule="evenodd" aria-hidden="true">
                  <path d="M11.5 2.25c5.105 0 9.25 4.145 9.25 9.25s-4.145 9.25-9.25 9.25-9.25-4.145-9.25-9.25 4.145-9.25 9.25-9.25zM6.997 15.983c-.051-.338-.828-5.802 2.233-8.873a4.395 4.395 0 013.13-1.28c1.27 0 2.49.51 3.39 1.42.91.9 1.42 2.12 1.42 3.39 0 1.18-.449 2.301-1.28 3.13C12.72 16.93 7 16 7 16l-.003-.017zM15.3 10.5l-2 .8-.8 2-.8-2-2-.8 2-.8.8-2 .8 2 2 .8z" />
                  <path d="M50.63 8c.13 0 .23.1.23.23V9c.7-.76 1.7-1.18 2.73-1.18 2.17 0 3.95 1.85 3.95 4.17s-1.77 4.19-3.94 4.19c-1.04 0-2.03-.43-2.74-1.18v3.77c0 .13-.1.23-.23.23h-1.4c-.13 0-.23-.1-.23-.23V8.23c0-.12.1-.23.23-.23h1.4zm-3.86.01c.01 0 .01 0 .01-.01.13 0 .22.1.22.22v7.55c0 .12-.1.23-.23.23h-1.4c-.13 0-.23-.1-.23-.23V15c-.7.76-1.69 1.19-2.73 1.19-2.17 0-3.94-1.87-3.94-4.19 0-2.32 1.77-4.19 3.94-4.19 1.03 0 2.02.43 2.73 1.18v-.75c0-.12.1-.23.23-.23h1.4zm26.375-.19a4.24 4.24 0 00-4.16 3.29c-.13.59-.13 1.19 0 1.77a4.233 4.233 0 004.17 3.3c2.35 0 4.26-1.87 4.26-4.19 0-2.32-1.9-4.17-4.27-4.17zM60.63 5c.13 0 .23.1.23.23v3.76c.7-.76 1.7-1.18 2.73-1.18 1.88 0 3.45 1.4 3.84 3.28.13.59.13 1.2 0 1.8-.39 1.88-1.96 3.29-3.84 3.29-1.03 0-2.02-.43-2.73-1.18v.77c0 .12-.1.23-.23.23h-1.4c-.13 0-.23-.1-.23-.23V5.23c0-.12.1-.23.23-.23h1.4zm-34 11h-1.4c-.13 0-.23-.11-.23-.23V8.22c.01-.13.1-.22.23-.22h1.4c.13 0 .22.11.23.22v.68c.5-.68 1.3-1.09 2.16-1.1h.03c1.09 0 2.09.6 2.6 1.55.45-.95 1.4-1.55 2.44-1.56 1.62 0 2.93 1.25 2.9 2.78l.03 5.2c0 .13-.1.23-.23.23h-1.41c-.13 0-.23-.11-.23-.23v-4.59c0-.98-.74-1.71-1.62-1.71-.8 0-1.46.7-1.59 1.62l.01 4.68c0 .13-.11.23-.23.23h-1.41c-.13 0-.23-.11-.23-.23v-4.59c0-.98-.74-1.71-1.62-1.71-.85 0-1.54.79-1.6 1.8v4.5c0 .13-.1.23-.23.23zm53.615 0h-1.61c-.04 0-.08-.01-.12-.03-.09-.06-.13-.19-.06-.28l2.43-3.71-2.39-3.65a.213.213 0 01-.03-.12c0-.12.09-.21.21-.21h1.61c.13 0 .24.06.3.17l1.41 2.37 1.4-2.37a.34.34 0 01.3-.17h1.6c.04 0 .08.01.12.03.09.06.13.19.06.28l-2.37 3.65 2.43 3.7c0 .05.01.09.01.13 0 .12-.09.21-.21.21h-1.61c-.13 0-.24-.06-.3-.17l-1.44-2.42-1.44 2.42a.34.34 0 01-.3.17zm-7.12-1.49c-1.33 0-2.42-1.12-2.42-2.51 0-1.39 1.08-2.52 2.42-2.52 1.33 0 2.42 1.12 2.42 2.51 0 1.39-1.08 2.51-2.42 2.52zm-19.865 0c-1.32 0-2.39-1.11-2.42-2.48v-.07c.02-1.38 1.09-2.49 2.4-2.49 1.32 0 2.41 1.12 2.41 2.51 0 1.39-1.07 2.52-2.39 2.53zm-8.11-2.48c-.01 1.37-1.09 2.47-2.41 2.47s-2.42-1.12-2.42-2.51c0-1.39 1.08-2.52 2.4-2.52 1.33 0 2.39 1.11 2.41 2.48l.02.08zm18.12 2.47c-1.32 0-2.39-1.11-2.41-2.48v-.06c.02-1.38 1.09-2.48 2.41-2.48s2.42 1.12 2.42 2.51c0 1.39-1.09 2.51-2.42 2.51z" />
                </svg>
              </a>
              <span aria-hidden="true" className="opacity-50">·</span>
              <a href="https://www.mapbox.com/feedback/" target="_blank" rel="noreferrer">Improve this map</a>
            </span>
          )}
        </div>
        {/* Seguimiento soltado al arrastrar: botón para volver a
            centrarte en tu posición en vivo. */}
        {showFollowBtn && (
          <button
            type="button"
            onClick={() => {
              const map = mapRef.current
              const last = points[points.length - 1]
              setFollowingBoth(true)
              if (map && last) map.easeTo({ center: [last.lng, last.lat], zoom: 16, duration: 600 })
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
            <li><a href="https://www.mapbox.com/" target="_blank" rel="noreferrer">Mapbox</a> — fondo deportivo (Streets v12 / Dark v11)</li>
            <li>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> — datos del mapa base</li>
            <li><a href="https://www.esri.com/" target="_blank" rel="noreferrer">Esri</a> — satélite (World Imagery)</li>
            <li><a href="https://www.maxar.com/" target="_blank" rel="noreferrer">Maxar</a> — imágenes de satélite</li>
            <li><a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> — Estilo Liberty, respaldo del fondo deportivo</li>
            <li><a href="https://www.openstreetmap.org/note/new" target="_blank" rel="noreferrer">Mejorar este mapa</a> — reporta una calle o un lugar en OpenStreetMap</li>
          </ul>
        </div>
      )}
    </div>
  )
}
