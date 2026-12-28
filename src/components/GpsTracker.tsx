import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { haversineKm, paceMinKm } from '../lib/utils'
import { computeNavigation, formatDistM } from '../lib/navigation'
import type { RecommendedRoute } from '../lib/routes'
import { routeDistanceKm } from '../lib/routes'
import { isNative } from '../lib/native'
import { getNativeCurrentPosition, startNativeWatch, stopNativeWatch } from '../lib/nativeGps'
import { getTodaySteps, healthAvailable, openHealthConnectSettings, requestStepsAccess } from '../lib/healthConnect'
import { getStepCount, requestStepPermission, startStepCounting, stepCounterSupported, stopStepCounting } from '../lib/stepCounter'
import { useLiveHeartRate } from '../lib/heartRate'
import LiveTrainingToggle from './LiveTrainingToggle'
import { haptic } from '../lib/haptics'
import BatterySaverBanner from './BatterySaverBanner'
import MapBottomSheet from './MapBottomSheet'
import { IconBike, IconCompass, IconRun, IconWalk } from './icons'
import type { SheetState } from './MapBottomSheet'
import type { Profile } from '../lib/types'
// El mapa (MapLibre, ~1 MB) solo se descarga cuando se muestra uno,
// no en la primera carga de la app: Entrenar abre sin esperarlo.
const MapView = lazy(() => import('./MapView'))

interface Point { lat: number; lng: number }

interface GpsResult {
  sport: string
  durationMin: number
  distanceKm: number
  route: Point[]
  /** Pasos contados durante la grabación. En la app nativa vienen del
   *  contador del sistema (TYPE_STEP_COUNTER, preciso) o de Health
   *  Connect; en web son un estimado del sensor de movimiento. */
  steps?: number
}

export interface GpsProgress { active: boolean; status: 'idle' | 'recording' | 'paused' | 'done'; seconds: number; distanceKm: number; sport: string }

const GPS_SAVED_KEY = 'pulso_local_gps_in_progress'

interface SavedGps { sport: string; seconds: number; distanceKm: number; points: Point[]; savedAt: number; steps?: number; startedAt?: number; pausedTotalMs?: number }

function loadSavedGps(): SavedGps | null {
  try {
    const raw = localStorage.getItem(GPS_SAVED_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SavedGps
    if (!parsed || !Array.isArray(parsed.points)) return null
    return parsed
  } catch {
    return null
  }
}

/** Rumbo (bearing) entre dos puntos, en grados 0–360 (0 = norte).
 *  El GPS no trae heading: se calcula del trazo entre los dos
 *  últimos puntos aceptados (spec §4). */
function bearingBetween(a: Point, b: Point): number {
  const dLng = ((b.lng - a.lng) * Math.PI) / 180
  const la1 = (a.lat * Math.PI) / 180
  const la2 = (b.lat * Math.PI) / 180
  const y = Math.sin(dLng) * Math.cos(la2)
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng)
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
}

/** Mediana de una lista (A2: velocidad sostenida, no instantánea). */
function medianOf(nums: number[]): number {
  if (nums.length === 0) return 0
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** Grabar con GPS: tiempo, distancia, ritmo, ruta, pausa y reanudar.
 *  Usa la API de geolocalización del navegador. Pide permiso de ubicación:
 *  sin permiso, muestra el mensaje y no graba.
 *  La grabación en curso se guarda en localStorage mientras graba, así
 *  sobrevive al cambiar de pestaña (Train ya no se desmonta) y a recargar:
 *  al volver queda en pausa, lista para reanudar donde iba.
 *  Con `guide` (ruta recomendada elegida en Rutas), la ruta
 *  se dibuja como línea lila punteada de referencia mientras grabas. */
export default function GpsTracker({ profile, onSave, onCancel, onShowManual, onDrawRoute, onProgress, guide, onClearGuide, children, sheetState, onSheetStateChange, headerActions, onOverlayChange }: { profile?: Profile; onSave: (r: GpsResult) => void | Promise<void>; onCancel: () => void; /** Overlay a pantalla completa abierto (cuenta atrás o celebración): Train lo usa para que el botón atrás lo cierre/cancele con el mecanismo que ya existe. null = sin overlay. */ onOverlayChange?: (close: (() => void) | null) => void; /** «Registrar manual» va a Perfil › Entrenamiento (Train lo cablea a Más › Perfil); sin él, onCancel es el respaldo. */ onShowManual?: () => void; onProgress?: (p: GpsProgress) => void; guide?: RecommendedRoute | null; onClearGuide?: () => void
  /** Contenido extra al final de la hoja (Train lo usa solo para la
   *  tarjeta de publicar tras guardar GPS; el resto de secciones
   *  vive en Perfil › Entrenamiento). */
  children?: ReactNode
  /** Estado de la hoja controlado por Train (contraída ~76 px /
   *  media 42% / expandida 85%, como en Sesiones → Mapa). Sin él,
   *  la hoja se controla sola y empieza en media. */
  sheetState?: SheetState
  onSheetStateChange?: (s: SheetState) => void
  /** Acciones en la pastilla flotante del mapa (Train pone ahí el
   *  interruptor de tema claro/oscuro). */
  headerActions?: ReactNode
  /** «Dibujar ruta» (diseño 5 pestañas): lleva a Explorar › Rutas. */
  onDrawRoute?: () => void
}) {
  const savedRef = useRef<SavedGps | null>(null)
  if (savedRef.current === null) savedRef.current = loadSavedGps()
  const saved = savedRef.current
  const [sport, setSport] = useState(saved?.sport || 'Caminata')
  // Espejo del deporte en un ref: el watcher GPS (nativo o web) se
  // registra una vez al iniciar y su callback cierra sobre el
  // handleFix de ese render; si el deporte cambiara solo en el
  // estado, el watcher seguiría usando el tope viejo. Leyendo el
  // ref, el tope de velocidad cambia en el siguiente fix sin
  // reiniciar el watch, el cronómetro ni la ruta.
  const sportRef = useRef(saved?.sport || 'Caminata')
  useEffect(() => { sportRef.current = sport }, [sport])
  // A1: pantalla Elegir — 4 tarjetas iguales. Sin grabación guardada
  // y sin haber elegido aún (y sin guía), se muestra Elegir en vez
  // del tracker; elegir fija el deporte (o auto) y abre la vista de
  // grabar. Con guía («Recorrer esta ruta») se salta Elegir.
  const [chosen, setChosen] = useState(!!saved || !!guide)
  useEffect(() => { if (guide) setChosen(true) }, [guide])
  // A2: detección automática por velocidad SOSTENIDA (mediana de los
  // últimos ~20 s de muestras GPS, no instantánea, que es ruidosa).
  // Mientras detecta (sin deporte confirmado) el filtro usa el tope
  // más permisivo (Ciclismo, 15 m/s) para no descartar distancia;
  // al confirmarse un deporte, aplica su tope desde ahí.
  const [autoMode, setAutoMode] = useState(false)
  const autoModeRef = useRef(false)
  const [confirmedSport, setConfirmedSport] = useState<string | null>(null)
  const confirmedSportRef = useRef<string | null>(null)
  // Zona de duda 15–20 km/h: la app NO adivina; muestra la caja de
  // sugerencia y solo cambia al confirmarse con un toque.
  const [sportSuggestion, setSportSuggestion] = useState<'Ciclismo' | 'Correr' | null>(null)
  const [suggestKmh, setSuggestKmh] = useState<number | null>(null)
  const speedSamplesRef = useRef<{ t: number; kmh: number }[]>([])
  function setAutoModeBoth(v: boolean) {
    autoModeRef.current = v
    setAutoMode(v)
    confirmedSportRef.current = null
    setConfirmedSport(null)
    setSportSuggestion(null)
    setSuggestKmh(null)
  }
  // Elegir desde las tarjetas: fija el deporte (o auto, con el
  // deporte actual como punto de partida) y abre el tracker.
  function chooseSport(s: string) {
    setAutoModeBoth(false)
    setSport(s)
    setChosen(true)
  }
  function chooseAuto() {
    setAutoModeBoth(true)
    setChosen(true)
  }
  // «Cambiar» en plena grabación pasa a manual: fija el deporte
  // tocado y apaga la detección (ver changeSport).
  function manualChangeSport(s: string) {
    setAutoModeBoth(false)
    changeSport(s)
  }
  function confirmSuggestion(s: 'Ciclismo' | 'Correr') {
    setSport(s)
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
    confirmedSportRef.current = s
    setConfirmedSport(s)
    setSportSuggestion(null)
    setSuggestKmh(null)
  }
  // Aviso en vivo por velocidad: el filtro de velocidad descarta en
  // silencio (por diseño), así que la racha de descartes seguidos
  // solo sirve para avisar en pantalla, no para cambiar el filtro.
  const [speedWarning, setSpeedWarning] = useState(false)
  const speedDiscardsRef = useRef(0)
  // Una grabación guardada se restaura en pausa: no se reanuda sola sin
  // que el usuario toque Reanudar (el navegador no daría GPS sin gesto).
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused' | 'done'>(saved ? 'paused' : 'idle')
  // Guardando el entrenamiento (doble toque): el botón se
  // deshabilita mientras onSave está en vuelo, para no guardar
  // dos veces el mismo GPS.
  const [saving, setSaving] = useState(false)
  // Ya guardado (ronda 1, criterio 8): tras guardar bien, Guardar y
  // Descartar quedan deshabilitados para no duplicar el guardado ni
  // borrar el resumen ya guardado. Ref además de state, como
  // startingRef, para cerrar la ventana entre toques. Se resetea al
  // empezar una grabación nueva y al terminarla (finish); si guardar
  // falla NO se activa y el reintento sigue posible.
  const [savedDone, setSavedDone] = useState(false)
  const savedDoneRef = useRef(false)
  function resetSavedDone() {
    savedDoneRef.current = false
    setSavedDone(false)
  }
  // Cuenta atrás al iniciar y celebración al guardar (spec
  // 2026-12-27, maqueta aprobada): overlays a pantalla completa
  // que NO cambian los estados idle|recording|paused|done. El
  // interruptor se guarda en el teléfono; prefers-reduced-motion
  // también apaga ambas aunque el interruptor esté activado.
  const [animOn, setAnimOn] = useState(() => {
    try { return localStorage.getItem('pulso_entrenar_animacion') !== '0' } catch { return true }
  })
  function animationsEnabled() {
    if (!animOn) return false
    try { return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches } catch { return true }
  }
  function toggleAnim() {
    const v = !animOn
    setAnimOn(v)
    try { localStorage.setItem('pulso_entrenar_animacion', v ? '1' : '0') } catch { /* noop */ }
  }
  const [countdown, setCountdown] = useState<3 | 2 | 1 | 0 | 'buscando' | null>(null)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const startGenRef = useRef(0)
  const pendingFixRef = useRef<Point | null>(null)
  const countdownDoneRef = useRef(false)
  const countdownTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const [celebrate, setCelebrate] = useState(false)
  const celebrateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [seconds, setSeconds] = useState(saved?.seconds || 0)
  const [distanceKm, setDistanceKm] = useState(saved?.distanceKm || 0)
  const [steps, setSteps] = useState(saved?.steps || 0)
  // Contador de pasos (sensor de movimiento): solo cuenta mientras
  // entrenas con la app abierta. En la web el navegador detiene la
  // app al cerrarla y con el móvil apagado ningún sensor cuenta nada:
  // eso es honesto y se dice en pantalla; el conteo en segundo plano
  // llega con la app nativa (Health Connect).
  // FUENTE DE PASOS (en orden, solo en la app nativa de Android):
  //   'system'  = contador del sistema (TYPE_STEP_COUNTER, plugin
  //               StepCounter): preciso, sigue contando con la
  //               pantalla apagada; al volver se lee el delta.
  //   'health'  = Health Connect: delta de los pasos de hoy entre el
  //               inicio y ahora (Samsung Health / Google Fit).
  //   'estimate'= estimación por picos de aceleración (DeviceMotion),
  //               solo con la app abierta; es la única en web.
  const [stepsOn, setStepsOn] = useState(true)
  const [stepsSource, setStepsSource] = useState<'system' | 'health' | 'estimate'>(() => (stepCounterSupported() ? 'system' : 'estimate'))
  const stepsSourceRef = useRef<'system' | 'health' | 'estimate'>(stepCounterSupported() ? 'system' : 'estimate')
  const stepPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Pasos ya contados antes de la sesión de conteo actual (al reanudar,
  // el contador nativo arranca de cero y se suma este offset).
  const stepsOffsetRef = useRef(0)
  const hcBaselineRef = useRef<number | null>(null)
  function setStepsSourceBoth(v: 'system' | 'health' | 'estimate') {
    stepsSourceRef.current = v
    setStepsSource(v)
  }
  const [stepsState, setStepsState] = useState<'idle' | 'counting' | 'unsupported' | 'denied'>('idle')
  const stepsRef = useRef(saved?.steps || 0)
  const lastStepAtRef = useRef(0)
  const prevMagRef = useRef(0)
  const motionEventsRef = useRef(0)
  const motionGrantedRef = useRef<boolean | null>(null)
  const [error, setError] = useState(saved ? 'Tienes una grabación sin terminar. Toca Reanudar para seguir donde ibas.' : '')
  const [points, setPoints] = useState<Point[]>(saved?.points || [])
  // Rumbo GPS del trazo (spec §4): bearing entre los dos últimos
  // puntos aceptados, solo si el desplazamiento es ≥ 10 m (evita
  // jitter parado). null = sin rumbo (parado, sin fix): la brújula
  // solo refleja el bearing del mapa, no inventa dirección.
  const [heading, setHeading] = useState<number | null>(null)
  // Pulso en vivo del sensor BLE (4ª estadística): lo publica la
  // pantalla Sensores al conectar la banda; sin sensor es null.
  const { hr: liveHr } = useLiveHeartRate()
  // Posición actual aceptada (ya pasó el filtro anti-deriva): es la
  // que usa la navegación guiada, para no dar indicaciones con saltos.
  const [currentPos, setCurrentPos] = useState<Point | null>(saved?.points?.length ? saved.points[saved.points.length - 1] : null)
  // B2: centro inicial del mapa al abrir Entrenar. Si ya hay posición
  // (restaurada o del primer fix), se usa ella; si no, se pide UNA
  // posición única cuando la pantalla se ve por primera vez (no al
  // arrancar la app: Train vive montado y oculto en otras pestañas,
  // y pedir GPS ahí sacaría el permiso sin venir a cuento). Solo si
  // no hay posición se usa CANCUN_CENTER (default de MapView).
  const [initialCenter, setInitialCenter] = useState<Point | null>(saved?.points?.length ? saved.points[saved.points.length - 1] : null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const initialCenterRequestedRef = useRef(false)
  useEffect(() => {
    const el = rootRef.current
    if (!el || initialCenterRequestedRef.current) return
    if (typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      if (initialCenterRequestedRef.current) return
      initialCenterRequestedRef.current = true
      io.disconnect()
      if (currentPos) { setInitialCenter(currentPos); return }
      const accept = (p: Point, accuracy: number) => {
        if (accuracy > 100) return
        setCurrentPos(p)
        setInitialCenter(p)
      }
      if (isNative()) {
        void getNativeCurrentPosition().then((p) => { if (p) accept({ lat: p.lat, lng: p.lng }, p.accuracy) }).catch(() => undefined)
        return
      }
      if (!('geolocation' in navigator)) return
      navigator.geolocation.getCurrentPosition(
        (pos) => accept({ lat: pos.coords.latitude, lng: pos.coords.longitude }, pos.coords.accuracy),
        () => undefined,
        { enableHighAccuracy: true, timeout: 8000 },
      )
    })
    io.observe(el)
    return () => io.disconnect()
    // Solo al montar: la posición restaurada ya está en currentPos
    // del primer render; pedirla otra vez no aporta nada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Navegación guiada: progreso, próximo giro y si te saliste de la ruta.
  const nav = useMemo(
    () => (guide && currentPos ? computeNavigation(currentPos, guide) : null),
    [guide, currentPos],
  )
  // "Volver a la ruta": centra el mapa en el punto más cercano de la guía.
  const [focusKey, setFocusKey] = useState(0)
  // Indicaciones por voz (apagado por defecto): dice los giros con
  // speechSynthesis, solo mientras grabas y solo cuando cambia la
  // indicación, para no hablar encima de la música.
  const [voiceOn, setVoiceOn] = useState(() => {
    try { return localStorage.getItem('pulso_nav_voice') === '1' } catch { return false }
  })
  const lastSpokenRef = useRef('')
  useEffect(() => {
    if (!voiceOn || status !== 'recording' || !nav) return
    if (nav.instruction === lastSpokenRef.current) return
    lastSpokenRef.current = nav.instruction
    try {
      const synth = window.speechSynthesis
      if (!synth) return
      synth.cancel()
      const u = new SpeechSynthesisUtterance(nav.instruction.replace(/^[^\w]+/u, ''))
      u.lang = 'es-MX'
      u.rate = 1
      synth.speak(u)
    } catch { /* sin voz en este navegador: la indicación sigue en pantalla */ }
  }, [voiceOn, status, nav])
  // Pausa automática por estar parado: se detecta deriva del GPS (la
  // posición salta sola 5-15 m sin moverse, sobre todo en modo avión o
  // dentro de casa) y se deja de sumar distancia hasta moverse de verdad.
  const [autoPaused, setAutoPaused] = useState(false)
  const watchId = useRef<number | null>(null)
  // App nativa: id del watcher en segundo plano (BackgroundGeolocation).
  const nativeWatcherId = useRef<string | null>(null)
  // Health Connect (solo app nativa): pasos de hoy leídos del teléfono.
  const [hcSteps, setHcSteps] = useState<number | null>(null)
  const [hcState, setHcState] = useState<'idle' | 'loading' | 'ok' | 'unavailable' | 'denied'>('idle')
  const [hcMsg, setHcMsg] = useState('')
  const lastPoint = useRef<Point | null>(null)
  // Cuándo se fijó el ancla (último punto ACEPTADO): la velocidad
  // implícita se mide desde el ancla, no desde la última lectura.
  // ANTES se medía desde la última lectura (lastFixAt se actualizaba
  // con CADA fix, también los descartados): caminando, cada fix queda
  // a ~5 m del ancla pero llega ~1 s después del anterior, así que la
  // "velocidad" salía 5 m/s o más y superaba el tope de Caminata
  // (2.5 m/s), y TODOS los fixes se descartaban para siempre: los
  // pasos subían (contador aparte) pero la distancia y el ritmo
  // quedaban en 0. Midiendo desde el ancla, 10 m en 7 s son 1.4 m/s
  // (caminar normal) y se acepta; un salto de deriva de 10 m en 1 s
  // desde el ancla sigue rechazándose (10 m/s). Por eso el ancla solo
  // se mueve al aceptar un fix, nunca al descartarlo.
  const anchorAtRef = useRef<number>(0)
  // Contador de descartes seguidos por el filtro de 200 m (Fase 3,
  // B1): tras un hueco real de señal, el ancla queda lejos y TODOS
  // los puntos se descartan para siempre. Con este contador se
  // re-ancla solo tras un hueco real (ver handleFix).
  const jumpDiscardsRef = useRef<number>(0)
  // Ventana de 30 s para detectar parado: distancia real aceptada en ella.
  const stillWindowStart = useRef<number>(0)
  const stillWindowDistKm = useRef<number>(0)
  const autoPausedRef = useRef(false)
  // Cronómetro por reloj (fix pantalla apagada): el intervalo de 1 s
  // solo refresca la pantalla; el tiempo real se calcula desde
  // startedAt menos el tiempo acumulado en pausa. Con la pantalla
  // apagada el WebView duerme y el intervalo no corre, pero al volver
  // el siguiente tick salta al valor correcto. Al restaurar una
  // sesión guardada (que queda en pausa), pausedAtRef es savedAt para
  // que el hueco hasta reanudar no se cuente como grabación.
  const startedAtRef = useRef<number | null>(saved?.startedAt ?? (saved ? saved.savedAt - (saved.seconds || 0) * 1000 : null))
  const pausedTotalRef = useRef(saved?.pausedTotalMs ?? 0)
  const pausedAtRef = useRef<number | null>(saved ? saved.savedAt : null)

  // Cronómetro por reloj: el intervalo solo refresca la pantalla; el
  // tiempo se calcula desde startedAt menos la pausa acumulada.
  useEffect(() => {
    if (status !== 'recording') return
    const tick = () => {
      if (startedAtRef.current == null) return
      setSeconds(Math.max(0, Math.floor((Date.now() - startedAtRef.current - pausedTotalRef.current) / 1000)))
    }
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [status])

  // Pedir permiso del sensor de movimiento: en iOS hay que pedirlo con
  // un gesto del usuario (por eso se pide en Iniciar/Reanudar, no aquí).
  // En Android/Chrome no hay prompt: el sensor se usa directo.
  async function requestMotionPermission(): Promise<boolean> {
    try {
      if (typeof DeviceMotionEvent === 'undefined') { setStepsState('unsupported'); return false }
      const dme = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }
      if (typeof dme.requestPermission === 'function') {
        const res = await dme.requestPermission()
        motionGrantedRef.current = res === 'granted'
        if (res !== 'granted') setStepsState('denied')
        return res === 'granted'
      }
      motionGrantedRef.current = true
      return true
    } catch {
      motionGrantedRef.current = null
      return true // si el permiso falla, se intenta igual con el listener
    }
  }

  // Contador de pasos con el sensor de movimiento, solo mientras grabas
  // y con la app abierta. Detección por picos de aceleración: cada paso
  // al caminar/correr produce un pico de la aceleración total por encima
  // de ~11 m/s² (la gravedad en reposo es ~9.8); se cuenta un paso por
  // cada cruce ascendente, con mínimo 300 ms entre pasos para no contar
  // el mismo paso dos veces. Es un estimado, no el podómetro del sistema.
  // SOLO se usa cuando stepsSource es 'estimate': en la app nativa el
  // contador del sistema (o Health Connect) manda y este listener ni
  // se registra.
  useEffect(() => {
    if (status !== 'recording' || !stepsOn || sport === 'Ciclismo' || stepsSource !== 'estimate') return
    if (motionGrantedRef.current === false) { setStepsState('denied'); return }
    if (typeof DeviceMotionEvent === 'undefined') { setStepsState('unsupported'); return }
    setStepsState('counting')
    motionEventsRef.current = 0
    prevMagRef.current = 0
    const onMotion = (e: DeviceMotionEvent) => {
      motionEventsRef.current += 1
      const a = e.accelerationIncludingGravity
      if (!a || a.x == null || a.y == null || a.z == null) return
      const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
      const prev = prevMagRef.current
      prevMagRef.current = mag
      // Cruce ascendente del umbral, con refractory de 300 ms.
      if (mag > 11.0 && prev <= 11.0) {
        const now = Date.now()
        if (now - lastStepAtRef.current >= 300) {
          lastStepAtRef.current = now
          stepsRef.current += 1
          setSteps(stepsRef.current)
        }
      }
    }
    window.addEventListener('devicemotion', onMotion)
    // Si en 6 s no llega ningún evento, este navegador no da el sensor:
    // se avisa y el GPS sigue normal, sin error.
    const t = setTimeout(() => {
      if (motionEventsRef.current === 0) setStepsState('unsupported')
    }, 6000)
    return () => {
      window.removeEventListener('devicemotion', onMotion)
      clearTimeout(t)
    }
  }, [status, stepsOn, sport, stepsSource])

  // Sesión de conteo de pasos (app nativa): contador del sistema
  // primero, Health Connect después, estimación si no hay ninguno.
  // Al reanudar, el contador arranca de cero y se suma lo ya contado.
  function stopStepSession() {
    if (stepPollRef.current !== null) { clearInterval(stepPollRef.current); stepPollRef.current = null }
    if (stepsSourceRef.current === 'system') void stopStepCounting()
  }

  async function initStepSession() {
    stopStepSession()
    if (!stepsOn || sport === 'Ciclismo') return
    stepsOffsetRef.current = stepsRef.current
    setStepsState('counting')
    // 1) Contador del sistema (preciso, sigue con pantalla apagada).
    if (stepCounterSupported()) {
      const granted = await requestStepPermission()
      if (granted && (await startStepCounting())) {
        setStepsSourceBoth('system')
        stepPollRef.current = setInterval(() => {
          void getStepCount().then((n) => {
            if (n === null) return
            const total = stepsOffsetRef.current + n
            stepsRef.current = total
            setSteps(total)
          })
        }, 2000)
        return
      }
    }
    // 2) Health Connect: delta de los pasos de hoy (respaldo).
    try {
      const avail = await healthAvailable()
      if (avail.available && (await requestStepsAccess())) {
        const base = await getTodaySteps()
        if (base !== null) {
          hcBaselineRef.current = base
          setStepsSourceBoth('health')
          stepPollRef.current = setInterval(() => {
            void getTodaySteps().then((today) => {
              if (today === null || hcBaselineRef.current === null) return
              const total = stepsOffsetRef.current + Math.max(0, today - hcBaselineRef.current)
              stepsRef.current = total
              setSteps(total)
            })
          }, 15000)
          return
        }
      }
    } catch { /* sin Health Connect: cae a la estimación */ }
    // 3) Estimación por aceleración (única opción en web).
    setStepsSourceBoth('estimate')
  }

  // Guardar el progreso mientras graba / en pausa: sobrevive a recargar.
  // Al terminar, guardar o descartar se borra.
  useEffect(() => {
    try {
      if (status === 'recording' || status === 'paused') {
        localStorage.setItem(GPS_SAVED_KEY, JSON.stringify({ sport, seconds, distanceKm, points, steps, savedAt: Date.now(), startedAt: startedAtRef.current ?? undefined, pausedTotalMs: pausedTotalRef.current }))
      } else {
        localStorage.removeItem(GPS_SAVED_KEY)
      }
    } catch { /* localStorage lleno o bloqueado: la grabación sigue en memoria */ }
  }, [status, seconds, distanceKm, points, sport, steps])

  // Avisar arriba (App) para la barrita "Grabando…".
  useEffect(() => {
    onProgress?.({ active: status === 'recording' || status === 'paused', status, seconds, distanceKm, sport })
  }, [status, seconds, distanceKm, sport, onProgress])

  // Mantener la pantalla encendida mientras graba (si el navegador lo permite).
  // Al volver a la app se pide de nuevo: el navegador puede soltarlo al
  // cambiar de pestaña. Fallback silencioso si no hay Wake Lock.
  useEffect(() => {
    if (status !== 'recording') return
    let lock: { release: () => void } | null = null
    let cancelled = false
    const nav = navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release: () => void }> } }
    const ask = () => {
      nav.wakeLock?.request('screen').then((l) => { if (!cancelled) lock = l }).catch(() => undefined)
    }
    ask()
    const onVisible = () => { if (document.visibilityState === 'visible') ask() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); lock?.release() }
  }, [status])

  useEffect(() => () => {
    stopStepSession()
    clearCountdownTimers()
    if (celebrateTimerRef.current) clearTimeout(celebrateTimerRef.current)
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current)
    if (nativeWatcherId.current !== null) void stopNativeWatch(nativeWatcherId.current)
  }, [])

  // Pasos de hoy desde Health Connect (solo app nativa de Android):
  // Samsung Health / Google Fit juntan ahí los pasos del teléfono, y
  // PULSO los lee con permiso del usuario. En web no existe.
  async function loadTodaySteps() {
    setHcState('loading')
    setHcMsg('')
    const avail = await healthAvailable()
    if (!avail.available) {
      setHcState('unavailable')
      setHcMsg(avail.reason || 'Health Connect no está en este teléfono. En Android 13 o menos hay que instalar "Health Connect by Android" desde Play Store.')
      return
    }
    const granted = await requestStepsAccess()
    if (!granted) {
      setHcState('denied')
      setHcMsg('No diste permiso para leer pasos. Puedes darlo en Ajustes de Health Connect.')
      return
    }
    const n = await getTodaySteps()
    if (n === null) {
      setHcState('unavailable')
      setHcMsg('No se pudieron leer los pasos de hoy. Revisa que Samsung Health o Google Fit sincronicen con Health Connect.')
      return
    }
    setHcSteps(n)
    setHcState('ok')
  }

  function stopWatch() {
    if (nativeWatcherId.current !== null) {
      void stopNativeWatch(nativeWatcherId.current)
      nativeWatcherId.current = null
    }
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
  }

  function setAutoPausedBoth(v: boolean) {
    autoPausedRef.current = v
    setAutoPaused(v)
  }

  // Una posición aceptada (ya pasó el filtro anti-deriva): es la misma
  // lógica para web y para nativo; solo cambia de dónde viene la posición.
  function handleFix(next: Point, accuracy: number) {
    const now = Date.now()
    // Velocidad implícita de este fix (A2: se guarda para la mediana
    // de velocidad sostenida; solo se registra si el punto se acepta).
    let fixSpeedMs = 0
    const prev = lastPoint.current
    if (!prev) { lastPoint.current = next; anchorAtRef.current = now; jumpDiscardsRef.current = 0; return }
    const d = haversineKm(prev, next)
    // Tiempo desde que se fijó el ANCLA (último punto aceptado), no
    // desde la última lectura: ver el comentario de anchorAtRef.
    const dtSec = Math.max(0.5, (now - anchorAtRef.current) / 1000)
    if (d > 0.2) {
      // Salto mayor a 200 m: error del GPS, se ignora... SALVO hueco
      // real de señal (Fase 3, B1). Sin esto, tras perder la señal
      // con desplazamiento, el ancla queda lejos y TODOS los puntos
      // se descartan para siempre (la grabación se congela; solo
      // Pausar/Reanudar manual la recuperaba). Re-anclar SOLO si
      // se cumplen TODAS: pasaron ≥60 s desde el último punto
      // aceptado y es el 2.º o 3.er descarte seguido con buena
      // precisión. La distancia del hueco NO se suma (se
      // inventaría); la ruta dibuja un tramo recto honesto hasta
      // la posición actual y el tiempo/distancia acumulados se
      // conservan.
      // Un descarte por salto no es un descarte por velocidad: corta
      // la racha del aviso en vivo.
      speedDiscardsRef.current = 0
      jumpDiscardsRef.current += 1
      const gapSec = (now - anchorAtRef.current) / 1000
      const n = jumpDiscardsRef.current
      if (gapSec >= 60 && (n === 2 || n === 3) && accuracy <= 25) {
        lastPoint.current = next
        anchorAtRef.current = now
        stillWindowStart.current = now
        stillWindowDistKm.current = 0
        setAutoPausedBoth(false)
        jumpDiscardsRef.current = 0
        setCurrentPos(next)
        setPoints((pts) => [...pts, next])
        setError('Se recuperó la señal: la grabación sigue desde tu posición actual; el tramo sin señal no se contó.')
      }
      return
    }
    // Velocidad implícita: un salto de 10 m en 1 s son 36 km/h, imposible
    // caminando. La deriva salta así; el movimiento real no.
    // El tope se lee del ref, no del estado: el watcher se registró al
    // iniciar y su handleFix es de ese render; con el ref, cambiar de
    // deporte en plena grabación cambia el tope en el siguiente fix.
    const speedMs = (d * 1000) / dtSec
    fixSpeedMs = speedMs
    // A2: mientras se detecta (auto sin deporte confirmado), el tope
    // es el más permisivo (Ciclismo, 15 m/s) para no descartar
    // distancia; al confirmarse un deporte, su tope manda desde ahí.
    const effectiveSport = autoModeRef.current && !confirmedSportRef.current ? 'Ciclismo' : sportRef.current
    const maxSpeedMs = effectiveSport === 'Ciclismo' ? 15 : effectiveSport === 'Correr' ? 6 : 2.5
    if (speedMs > maxSpeedMs) {
      // Descarte por velocidad, silencioso por diseño... pero se
      // cuenta la racha para avisar en vivo: sin aviso, ir más rápido
      // que el deporte elegido se ve igual que "no marca nada".
      speedDiscardsRef.current += 1
      if (speedDiscardsRef.current >= 3) setSpeedWarning(true)
      return
    }
    // Ventana de 30 s: si en 30 s no se acumuló movimiento real
    // (menos de 10 m), estás parado: entra la pausa automática y los
    // saltos de deriva ya no se suman. El cronómetro sigue corriendo.
    if (now - stillWindowStart.current >= 30000) {
      const wasStill = stillWindowDistKm.current < 0.010
      stillWindowStart.current = now
      stillWindowDistKm.current = 0
      if (wasStill) setAutoPausedBoth(true)
    }
    if (autoPausedRef.current) {
      // Parado: solo un desplazamiento grande (>= 15 m desde el ancla)
      // y con buena precisión reanuda el conteo. Los saltos chicos de
      // deriva no mueven el ancla, así que no se acumulan.
      if (d < 0.015 || accuracy > 15) return
      setAutoPausedBoth(false)
      stillWindowStart.current = now
      stillWindowDistKm.current = 0
    } else {
      // Umbral de ruido: menos de 8 m desde el ancla se ignora y el
      // ancla NO se mueve, así el movimiento real lento (caminar 1-2 m
      // por lectura) se acumula hasta pasar 8 m y sí se suma, mientras
      // que los saltos de deriva quedan atrapados alrededor del ancla.
      // Con señal floja (accuracy > 15 m) el umbral sube a 10 m.
      const minMoveKm = accuracy > 15 ? 0.010 : 0.008
      if (d < minMoveKm) return
    }
    // El ancla se mueve SOLO al aceptar el punto: aquí también se
    // actualiza el tiempo del ancla (la velocidad se mide desde aquí).
    // Un punto aceptado corta la racha de descartes por salto (B1) y
    // también la racha de descartes por velocidad (el aviso se quita:
    // ya vuelve a marcar).
    lastPoint.current = next
    anchorAtRef.current = now
    // Rumbo del trazo: solo con desplazamiento real (≥ 10 m desde el
    // último punto aceptado); parado no se actualiza, así el mapa no
    // gira solo por jitter del GPS.
    if (d >= 0.010) setHeading(bearingBetween(prev, next))
    jumpDiscardsRef.current = 0
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
    stillWindowDistKm.current += d
    setCurrentPos(next)
    setDistanceKm((km) => km + d)
    setPoints((pts) => [...pts, next])
    // A2: muestra de velocidad sostenida + detección (solo con fixes
    // aceptados, nunca con descartes ni saltos de deriva).
    recordSpeedSample(fixSpeedMs)
    runAutoDetection()
  }

  // A2: guarda la velocidad de cada fix aceptado (ventana ~20 s) y
  // detecta el deporte por su MEDIANA sostenida (≥5 muestras en ≥10 s).
  // Umbrales: caminata ≤9 km/h, carrera 9–20, ciclismo >20. Zona de
  // duda 15–20 km/h: NO se adivina, se muestra la caja de sugerencia
  // y solo cambia al confirmarse con un toque.
  function recordSpeedSample(speedMs: number) {
    const now = Date.now()
    const arr = speedSamplesRef.current.filter((s) => now - s.t <= 20000)
    arr.push({ t: now, kmh: speedMs * 3.6 })
    speedSamplesRef.current = arr
  }
  function runAutoDetection() {
    if (!autoModeRef.current) return
    const now = Date.now()
    const win = speedSamplesRef.current.filter((s) => now - s.t <= 20000)
    if (win.length < 5) return
    if ((win[win.length - 1].t - win[0].t) / 1000 < 10) return
    const med = medianOf(win.map((s) => s.kmh))
    if (med <= 9) {
      if (sportRef.current !== 'Caminata') applyDetectedSport('Caminata')
      setSportSuggestion(null)
      setSuggestKmh(null)
      return
    }
    if (med < 15) {
      if (sportRef.current !== 'Correr') applyDetectedSport('Correr')
      setSportSuggestion(null)
      setSuggestKmh(null)
      return
    }
    if (med <= 20) {
      // Zona de duda: solo se sugiere si aún no hay deporte confirmado
      // (si ya confirmaste uno, se queda hasta que la mediana salga
      // clara de la zona).
      if (!confirmedSportRef.current) {
        setSportSuggestion(sportRef.current === 'Ciclismo' ? 'Ciclismo' : 'Correr')
        setSuggestKmh(Math.round(med))
      }
      return
    }
    if (sportRef.current !== 'Ciclismo') applyDetectedSport('Ciclismo')
    setSportSuggestion(null)
    setSuggestKmh(null)
  }
  // Cambio de deporte por detección: como changeSport, pero leyendo el
  // ref (handleFix corre en el watcher, con el render de inicio).
  function applyDetectedSport(s: string) {
    setSport(s)
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
    confirmedSportRef.current = s
    setConfirmedSport(s)
  }

  function startWatch(from: Point) {
    lastPoint.current = from
    anchorAtRef.current = Date.now()
    jumpDiscardsRef.current = 0
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
    stillWindowStart.current = Date.now()
    stillWindowDistKm.current = 0
    setAutoPausedBoth(false)
    // APP NATIVA: watcher en segundo plano (BackgroundGeolocation). En
    // Android corre un servicio en primer plano con notificación y las
    // posiciones siguen llegando con la pantalla apagada, como Strava.
    // En web se usa el watchPosition del navegador, que se pausa al
    // apagar la pantalla.
    if (isNative()) {
      void startNativeWatch(
        (fix) => {
          if (fix.accuracy > 25) return // punto poco preciso, se descarta
          handleFix({ lat: fix.lat, lng: fix.lng }, fix.accuracy)
        },
        (msg) => setError(msg),
      )
        .then((id) => { nativeWatcherId.current = id })
        .catch(() => setError('No se pudo iniciar el GPS en segundo plano. Revisa el permiso de ubicación en Ajustes.'))
      return
    }
    watchId.current = navigator.geolocation.watchPosition(
      (pos2) => {
        if (pos2.coords.accuracy > 25) return // punto poco preciso, se descarta
        handleFix({ lat: pos2.coords.latitude, lng: pos2.coords.longitude }, pos2.coords.accuracy)
      },
      () => setError('Se perdió la señal GPS. La grabación sigue con lo que llevaba.'),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    )
  }

  function pause() {
    // Antes la pausa solo cambiaba el texto: el watch seguía sumando
    // distancia. Ahora sí se detiene el GPS hasta reanudar.
    stopWatch()
    stopStepSession()
    pausedAtRef.current = Date.now()
    setStatus('paused')
  }

  // El primer punto también pasa el filtro de precisión: antes
  // getCurrentPosition aceptaba cualquier accuracy, así que la grabación
  // podía arrancar anclada a un punto con ±50 m de error y de ahí salían
  // los primeros saltos fantasma. Si la señal es muy débil, no arranca
  // y pide salir al aire libre, en vez de inventar distancia.
  function acceptFirstFix(lat: number, lng: number, accuracy: number, onOk: (p: Point) => void, onFail: (msg: string) => void) {
    if (accuracy > 25) {
      onFail(`Señal GPS muy débil (precisión ±${Math.round(accuracy)} m). Sal al aire libre, espera unos segundos y vuelve a tocar Iniciar.`)
      return
    }
    onOk({ lat, lng })
  }

  // Primera posición: en nativo con el plugin de Capacitor, en web con
  // el navegador. Si no hay GPS, se avisa (no se inventa un punto).
  // Todo fallo (sin permiso, señal débil o sin GPS) llega al caller
  // por onFail con su mensaje, para que la cuenta atrás se cierre y
  // el error se vea en la vista previa (antes la señal débil ponía
  // el error sin avisar y el arranque quedaba colgado).
  function requestFirstFix(onOk: (p: Point) => void, onFail: (msg: string) => void) {
    const sinPermiso = 'No diste permiso de ubicación. Pulso la ubicación para este sitio y vuelve a intentar.'
    if (isNative()) {
      void getNativeCurrentPosition().then((p) => {
        if (!p) { onFail(sinPermiso); return }
        acceptFirstFix(p.lat, p.lng, p.accuracy, onOk, onFail)
      })
      return
    }
    if (!('geolocation' in navigator)) {
      onFail('Este teléfono o navegador no tiene GPS disponible. Usa el registro manual.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => acceptFirstFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, onOk, onFail),
      () => onFail(sinPermiso),
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  function resume() {
    setError('')
    // Permiso del sensor de pasos: se pide con el toque (gesto del
    // usuario). No bloquea el GPS: si lo niegan, solo no hay pasos.
    if (stepsOn && sport !== 'Ciclismo') void requestMotionPermission()
    requestFirstFix(
      (p) => {
        // La pausa no suma tiempo: el tramo en pausa se acumula y se
        // descuenta del reloj (incluye el hueco si la sesión se
        // restauró de localStorage en pausa).
        if (pausedAtRef.current != null) {
          pausedTotalRef.current += Date.now() - pausedAtRef.current
          pausedAtRef.current = null
        }
        if (startedAtRef.current == null) startedAtRef.current = Date.now() - seconds * 1000 - pausedTotalRef.current
        // Si hay ruta guardada, se sigue desde ahí sin borrar nada;
        // si no, este es el primer punto.
        if (points.length === 0) setPoints([p])
        setCurrentPos(p)
        setStatus('recording')
        startWatch(p)
        void initStepSession()
      },
      (msg) => setError(msg),
    )
  }

  function clearCountdownTimers() {
    countdownTimersRef.current.forEach((t) => clearTimeout(t))
    countdownTimersRef.current = []
  }

  // Arranque real de la grabación nueva: reloj, watch y pasos
  // empiezan aquí (en «¡Vamos!» si hubo cuenta atrás), igual que
  // antes empezaban al llegar el primer fix.
  function beginRecording(p: Point) {
    resetSavedDone()
    clearCountdownTimers()
    setCountdown(null)
    startingRef.current = false
    setStarting(false)
    pendingFixRef.current = null
    countdownDoneRef.current = false
    startedAtRef.current = Date.now()
    pausedTotalRef.current = 0
    pausedAtRef.current = null
    setSeconds(0)
    setDistanceKm(0)
    setSteps(0)
    stepsRef.current = 0
    setPoints([p])
    setCurrentPos(p)
    setStatus('recording')
    startWatch(p)
    void initStepSession()
  }

  // Cancelar la cuenta atrás (botón o atrás): se aborta el
  // arranque. El token de generación hace que un fix que llegue
  // tarde se ignore: no watch, no reloj, no guardado.
  function cancelCountdown() {
    startGenRef.current += 1
    clearCountdownTimers()
    setCountdown(null)
    startingRef.current = false
    setStarting(false)
    pendingFixRef.current = null
    countdownDoneRef.current = false
  }

  function start() {
    if (startingRef.current) return
    haptic(18)
    resetSavedDone()
    startingRef.current = true
    setStarting(true)
    setError('')
    // Grabación nueva: la detección automática empieza de cero.
    speedSamplesRef.current = []
    // Permiso del sensor de pasos: se pide con el toque (gesto del
    // usuario). No bloquea el GPS: si lo niegan, solo no hay pasos.
    if (stepsOn && sport !== 'Ciclismo') void requestMotionPermission()
    const gen = ++startGenRef.current
    pendingFixRef.current = null
    countdownDoneRef.current = false
    const conCuenta = animationsEnabled()
    // El primer fix se pide en paralelo desde el toque, para que
    // la cuenta atrás no retrase el arranque.
    requestFirstFix(
      (p) => {
        if (gen !== startGenRef.current) return
        pendingFixRef.current = p
        setCurrentPos(p)
        if (!conCuenta || countdownDoneRef.current) beginRecording(p)
      },
      (msg) => {
        if (gen !== startGenRef.current) return
        clearCountdownTimers()
        setCountdown(null)
        startingRef.current = false
        setStarting(false)
        pendingFixRef.current = null
        countdownDoneRef.current = false
        setError(msg)
      },
    )
    if (!conCuenta) return
    setCountdown(3)
    const pasos: (3 | 2 | 1 | 0)[] = [2, 1, 0]
    pasos.forEach((n, i) => {
      countdownTimersRef.current.push(setTimeout(() => {
        if (gen !== startGenRef.current) return
        setCountdown(n)
        if (n === 0) {
          try { navigator.vibrate?.(60) } catch { /* sin vibración: no pasa nada */ }
        }
      }, 720 * (i + 1)))
    })
    countdownTimersRef.current.push(setTimeout(() => {
      if (gen !== startGenRef.current) return
      countdownDoneRef.current = true
      const p = pendingFixRef.current
      if (p) beginRecording(p)
      else setCountdown('buscando')
    }, 720 * 3 + 650))
  }

  function closeCelebration() {
    if (celebrateTimerRef.current) {
      clearTimeout(celebrateTimerRef.current)
      celebrateTimerRef.current = null
    }
    setCelebrate(false)
  }

  // Avisar a Train si hay overlay abierto, para que el botón
  // atrás cancele la cuenta atrás o cierre la celebración con el
  // mecanismo que ya existe (sin tocar App ni backButton).
  useEffect(() => {
    onOverlayChange?.(countdown !== null ? cancelCountdown : celebrate ? closeCelebration : null)
    // Solo cuando cambia qué overlay está abierto; las funciones
    // usan refs y setters estables.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdown, celebrate])

  // Guardar: la celebración solo sale si onSave terminó bien. Si
  // falla, Train ya mostró el error y el resumen queda intacto
  // para reintentar (sin celebración).
  async function saveWorkout() {
    if (saving || savedDoneRef.current) return
    setSaving(true)
    try {
      await onSave({ sport, durationMin: Math.max(1, Math.round(minutes)), distanceKm: Math.round(distanceKm * 100) / 100, route: points, steps: steps > 0 ? steps : undefined })
      savedDoneRef.current = true
      setSavedDone(true)
      if (animationsEnabled()) {
        setCelebrate(true)
        celebrateTimerRef.current = setTimeout(closeCelebration, 2800)
      }
    } catch {
      // El error lo muestra Train con su `err`; aquí no se celebra.
    } finally {
      setSaving(false)
    }
  }

  function finish() {
    resetSavedDone()
    stopWatch()
    stopStepSession()
    setStatus('done')
  }

  // Volver a la vista previa (idle) limpio: lo usan Descartar (antes
  // de guardar) y «Nueva grabación» (tras guardar bien, ronda 2:
  // sin esto el resumen guardado era un callejón sin salida y no se
  // podía grabar otra vez en la misma sesión).
  function resetToIdle() {
    resetSavedDone()
    setStatus('idle')
    setSeconds(0)
    setDistanceKm(0)
    setPoints([])
    setSteps(0)
    stepsRef.current = 0
    startedAtRef.current = null
    pausedTotalRef.current = 0
    pausedAtRef.current = null
    setError('')
  }

  // Cambiar de deporte EN MEDIO de la grabación: solo cambia el tope
  // de velocidad para los siguientes fixes (el watcher en marcha lo
  // lee vía sportRef). No se reinicia el watch, el cronómetro, la
  // distancia, la ruta ni el ancla: todo lo acumulado se conserva.
  // El aviso de velocidad se quita: con el deporte nuevo, la racha
  // de descartes empieza de cero.
  function changeSport(s: string) {
    if (s === sport) return
    setSport(s)
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
  }

  const minutes = seconds / 60
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  // Ritmo y velocidad para las celdas: el valor va grande y la unidad
  // chica al lado (antes paceMinKm devolvía "25:42 min/km" todo en
  // text-xl y la unidad se partía a otra línea pareciendo otro número).
  // paceMinKm no se toca: en texto corrido (resumen, historial) la
  // unidad dentro de la frase se lee bien.
  const paceStr = paceMinKm(distanceKm, minutes)
  const paceValue = paceStr === '—' ? '—' : paceStr.replace(' min/km', '')
  const speedValue = distanceKm > 0 && minutes > 0 ? (distanceKm / (minutes / 60)).toFixed(1) : '0'

  // Mapa real de la ruta (MapLibre oscuro, 3D): la ruta se dibuja en
  // vivo en rojo pulso, el mapa sigue tu posición. Sin internet no
  // cargan las calles, pero la ruta y la distancia con GPS sí se
  // siguen grabando. Marcadores: inicio teal, posición actual roja.
  // Si vienes de una ruta recomendada, su trazado sale en lila
  // punteado como guía para seguirlo.
  const routeMarkers = points.length > 0 ? [
    { key: 'inicio', lat: points[0].lat, lng: points[0].lng, emoji: '🟢', color: '#14B8A6', popupHtml: '<b>Inicio</b>' },
    ...(points.length > 1 ? [{ key: 'ahora', lat: points[points.length - 1].lat, lng: points[points.length - 1].lng, emoji: '📍', color: '#E63946', popupHtml: '<b>Estás aquí</b>' }] : []),
    // B2: sin puntos aún, el marcador azul «yo» sale desde currentPos
    // (la posición ya conocida al abrir), no solo cuando hay ruta.
  ] : currentPos ? [
    { key: 'yo', lat: currentPos.lat, lng: currentPos.lng, emoji: '', color: '#2B7FFF', popupHtml: '<b>Estás aquí</b>', kind: 'you' as const },
  ] : []
  // Hoja inferior (T2): la misma hoja de Sesiones → Mapa, con sus 3
  // estados (contraída ~76 px / media 42% / expandida 85%, en
  // escritorio panel lateral de ~380 px). En contraída sigue
  // visible el progreso en vivo (tiempo · distancia), para no
  // perder la grabación de vista. El estado lo controla Train
  // (lo sube a expandida al guardar, para mostrar la tarjeta de
  // publicar); sin control, la hoja se maneja sola. Vive ANTES de
  // `routeMap` porque MapView necesita saber si la tarjeta de
  // estadísticas flota (ver `statsCardFloating`).
  const [innerSheet, setInnerSheet] = useState<SheetState>('medium')
  const sheet = sheetState ?? innerSheet
  function setSheet(next: SheetState) {
    if (onSheetStateChange) onSheetStateChange(next)
    else setInnerSheet(next)
  }
  // Tarjeta de estadísticas flotando sobre el mapa: solo grabando o
  // en pausa con la hoja contraída (H1 diseñador). Se pasa a MapView
  // para que la fila de atribución suba y no quede tapada.
  const statsCardFloating = (status === 'recording' || status === 'paused') && sheet === 'collapsed'
  const routeMap = (
    <Suspense fallback={<div className="flex h-full items-center justify-center bg-base-200 text-sm font-bold text-base-content">Cargando mapa…</div>}>
      <MapView
        center={initialCenter ?? (points.length > 0 ? points[points.length - 1] : guide ? guide.points[0] : undefined)}
        zoom={initialCenter || currentPos || points.length > 0 ? 16 : 15}
        userPosition={currentPos ?? undefined}
        points={points}
        guidePoints={guide?.points}
        markers={routeMarkers}
        follow
        focus={nav?.nearestPoint}
        focusKey={focusKey}
        defaultBasemap={guide?.zone === 'Isla Mujeres' ? 'satellite' : 'dark'}
        offlineNote="📶 Sin internet: el mapa no carga las calles, pero tu ruta se sigue grabando con GPS."
        immersive
        statsCardFloating={statsCardFloating}
        heading={heading}
        followHeading={(status === 'recording' || status === 'paused') && heading !== null}
      />
    </Suspense>
  )

  const gpsBadge = status === 'recording'
    ? { cls: 'badge-error', label: '● Grabando' }
    : status === 'paused'
      ? { cls: 'badge-warning', label: '⏸ Pausado' }
      : status === 'done'
        ? { cls: 'badge-success', label: '✓ Terminado' }
        : { cls: 'badge-success', label: 'GPS listo' }
  // N6: el título colapsado ya NO lleva los números (tiempo ·
  // distancia): viven en UN solo lugar, la tarjeta flotante de
  // estadísticas. Aquí solo el estado y el deporte.
  const collapsedTitle = status === 'recording'
    ? `● Grabando · ${sport}`
    : status === 'paused'
      ? `⏸ Pausado · ${sport}`
      : status === 'done'
        ? 'Resumen listo · toca para guardar'
        : 'Grabar con GPS'

  // T1b: tarjeta de estadísticas en vivo (números ENORMES, text-3xl/
  // 4xl/5xl, Sora, tabular-nums), solo grabando o en pausa. Es UNA
  // sola constante que se renderiza en un solo sitio según el estado
  // de la hoja (H1/H2b): flota sobre el mapa SOLO si la hoja está
  // contraída (wrapper absolute abajo); en media o expandida vive
  // DENTRO de la hoja, primera en la sección de grabando cuando NO
  // hay guía y justo después de la caja de navegación cuando hay
  // guía activa, para que nunca tape la pastilla «🏃 Entrenar» ni el
  // badge de GPS ni los controles del mapa (flotando en media tapaba
  // la brújula y «2D/3D»). En modo dock la hoja es un hermano flex
  // del mapa, sin z-10 (ese z-10 solo existe en la rama no-dock de
  // MapBottomSheet): la separación es por layout, no por apilado
  // (N3). La tarjeta flota a bottom-12 para librar el control de
  // atribución compacto de MapLibre, abajo a la derecha del mapa
  // (H2). px-2 por stat para que a 360 px un ritmo lento (≥10 min/km)
  // no recorte la tercera estadística (H3). La caja de pasos se queda
  // en la hoja.
  const statsCard = (
    <div className="stats stats-horizontal w-full bg-base-200 shadow-xs">
      <div className="stat px-2 py-2 place-items-center text-center">
        <div className="stat-title pulso-text-soft text-[11px] font-bold uppercase tracking-wider">Tiempo</div>
        <div className="stat-value font-sora text-3xl min-[400px]:text-4xl font-extrabold tabular-nums sm:text-5xl">{mm}:{ss}</div>
        <div className="stat-desc pulso-text-soft">en movimiento</div>
      </div>
      <div className="stat px-2 py-2 place-items-center text-center">
        <div className="stat-title pulso-text-soft text-[11px] font-bold uppercase tracking-wider">Distancia</div>
        <div className="stat-value font-sora text-3xl min-[400px]:text-4xl font-extrabold tabular-nums sm:text-5xl">{distanceKm.toFixed(2)}</div>
        <div className="stat-desc pulso-text-soft">km</div>
      </div>
      <div className="stat px-2 py-2 place-items-center text-center">
        <div className="stat-title pulso-text-soft text-[11px] font-bold uppercase tracking-wider">{sport === 'Ciclismo' ? 'Velocidad' : 'Ritmo'}</div>
        <div className="stat-value font-sora text-3xl min-[400px]:text-4xl font-extrabold tabular-nums sm:text-5xl">{sport === 'Ciclismo' ? speedValue : paceValue}</div>
        <div className="stat-desc pulso-text-soft">{sport === 'Ciclismo' ? 'km/h' : 'min/km'}</div>
      </div>
      {/* 4ª estadística: pulso en vivo del sensor BLE (banda de pecho).
          Sin sensor conectado muestra «—»: el reloj no da pulso en
          vivo (sus datos llegan después por Health Connect). */}
      <div className="stat px-2 py-2 place-items-center text-center">
        <div className="stat-title pulso-text-soft text-[11px] font-bold uppercase tracking-wider">Pulso</div>
        <div className="stat-value font-sora text-3xl min-[400px]:text-4xl font-extrabold tabular-nums sm:text-5xl">{liveHr !== null ? liveHr : '—'}</div>
        <div className="stat-desc pulso-text-soft">{liveHr !== null ? 'lpm · en vivo' : 'sin sensor'}</div>
      </div>
    </div>
  )

  // Mapa protagonista a pantalla completa + hoja inferior (ver
  // docs/fix-entrenar-limpio.md y el patrón de Sesiones → Mapa):
  // el contenedor es fixed y llega hasta encima de la navegación +
  // el dock de música (que quedan visibles y funcionales por
  // encima), así la hoja nunca tapa la barrita de música. Dentro
  // de Entrenar NO se reserva la barrita «Grabando» (52 px): App
  // solo la muestra fuera de esta pestaña, y reservarla dejaba un
  // hueco muerto bajo la hoja grabando (etapa 2, ronda 1). Fuera
  // de Entrenar (Sesiones/Rutas) la variante -gps sigue igual.
  // El mapa real no se toca: solo cambia el
  // layout que lo contiene (MapView immersive llena el área).
  // Elegir abierto: el overlay a pantalla completa sobre el mapa
  // (N4). Se calcula una vez y se usa para la condición del overlay
  // y para no renderizar `headerActions` en el encabezado de la hoja
  // mientras el overlay está abierto (evita el toggle de tema
  // duplicado en el DOM, alcanzable por teclado aunque no se vea).
  const elegirOpen = status === 'idle' && !chosen

  // Ruta real normalizada para la celebración: se dibuja en rosa
  // sobre el fondo oscuro. Con menos de 2 puntos va la línea de
  // pulso de PULSO. Se muestrea a ~120 puntos para no cargar el DOM.
  const celebrateRoute = (() => {
    const W = 300
    const H = 170
    if (points.length < 2) {
      return { d: 'M10 90 L70 90 L92 38 L118 132 L140 90 L290 90', start: { x: 10, y: 90 }, end: { x: 290, y: 90 } }
    }
    const paso = Math.max(1, Math.ceil(points.length / 120))
    const muestra = points.filter((_, i) => i % paso === 0 || i === points.length - 1)
    const latMedia = muestra.reduce((a, p) => a + p.lat, 0) / muestra.length
    const kx = Math.cos((latMedia * Math.PI) / 180)
    const xs = muestra.map((p) => p.lng * kx)
    const ys = muestra.map((p) => p.lat)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const pad = 20
    const escala = Math.min((W - pad * 2) / Math.max(maxX - minX, 1e-9), (H - pad * 2) / Math.max(maxY - minY, 1e-9))
    const ancho = (maxX - minX) * escala
    const alto = (maxY - minY) * escala
    const ox = (W - ancho) / 2
    const oy = (H - alto) / 2
    const pts = muestra.map((p) => ({
      x: ox + (p.lng * kx - minX) * escala,
      y: oy + (maxY - p.lat) * escala,
    }))
    return {
      d: pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '),
      start: pts[0],
      end: pts[pts.length - 1],
    }
  })()
  const confetti = Array.from({ length: 24 }, (_, i) => ({
    left: `${(i * 37) % 100}%`,
    delay: `${(i % 9) * 0.22}s`,
    color: ['#F06292', '#FFD166', '#9B6DD6', '#5FD0A5', '#FFFFFF'][i % 5],
  }))

  return (
    <div ref={rootRef} className="pulso-map-immersive" style={(countdown !== null || celebrate) ? { zIndex: 50, bottom: 0 } : undefined}>
      <div className="relative min-h-0 flex-1">
        {routeMap}
        {/* Pulido 1.0.19 (Entrenar limpio): sin pastilla flotante
            «🏃 Entrenar + GPS listo» sobre el mapa; el estado del
            GPS se ve una sola vez, en el encabezado de la hoja. */}
        {/* T1b (H2b): la tarjeta flota sobre el mapa SOLO si la hoja
            está contraída (en media o expandida vive dentro de la
            hoja): en media flotando tapaba los controles del mapa
            (brújula, 2D/3D). bottom-12 libra el control de
            atribución compacto de MapLibre, abajo a la derecha (H2);
            arriba están la pastilla (safe-area+10 px) y los controles
            derechos del mapa (safe-area+58 px; la columna izquierda
            va a 96 px). El markup de la tarjeta vive en `statsCard`. */}
        {(statsCardFloating) && (
          <div className="absolute bottom-12 left-2 right-2 z-20">{statsCard}</div>
        )}
      </div>
      <MapBottomSheet
        dock
        title="Entrenar"
        count={0}
        collapsedTitle={collapsedTitle}
        state={sheet}
        onStateChange={setSheet}
        sheetClassName="bg-base-100"
        mediumDockClassName="h-[50%]"
        header={(
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-black text-base-content">Grabar con GPS</p>
            <div className="flex items-center gap-2">
              <span className={`badge ${gpsBadge.cls} gap-1.5 font-semibold`}>{gpsBadge.label}</span>
              {/* Fase 1 (spec §4.2): el interruptor Claro/Oscuro de
                  Train vive aquí, visible en el encabezado de la
                  hoja, no en la pastilla del mapa. No se renderiza
                  mientras el overlay de Elegir está abierto (N4):
                  allí ya vive su propia copia y el trasero quedaría
                  alcanzable por teclado aunque no se vea. */}
              {!elegirOpen && headerActions}
            </div>
          </div>
        )}
      >
      <div className="space-y-3 pb-1">
        {/* El aviso de ahorro de energía va DESPUÉS de «Iniciar»
            (abajo, en idle): arriba empujaba la acción principal
            fuera de la hoja media (etapa 2, ronda 1). Sigue en la
            hoja, visible al desplazar, antes de grabar. */}
        {/* Compartir ubicación en tiempo real (A3d): el interruptor
            vive aquí en la hoja; en Elegir no se muestra. */}
        {profile && (status !== 'idle' || chosen) && (
          <LiveTrainingToggle
            profileId={profile.id}
            profileName={profile.name}
            sport={sport}
            isRecording={status === 'recording'}
            position={currentPos}
          />
        )}
        {guide && (
          <p className="flex min-h-[44px] items-center justify-between gap-2 rounded-box bg-primary/10 px-2 py-1 text-sm font-semibold text-base-content">
            <span className="min-w-0 truncate">🗺️ Siguiendo ruta: {guide.name}</span>
            {onClearGuide && <button className="min-h-[44px] shrink-0 px-1 text-xs underline" onClick={onClearGuide}>Quitar guía</button>}
          </p>
        )}

        {/* T1a: Elegir ya NO vive en la hoja: ahora es un overlay a
            pantalla completa sobre el mapa (ver después de la hoja). */}

        {status === 'idle' && chosen && (
          <div className="space-y-3">
            {guide && (
              <div className="flex min-h-[44px] items-center justify-between gap-2">
                <p className="pulso-text-soft min-w-0 text-xs font-semibold">Ruta lila · {routeDistanceKm(guide).toFixed(1)} km aprox. · giros al iniciar</p>
                <label className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-base-content">
                  <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={voiceOn} onChange={(e) => {
                    const v = e.target.checked
                    setVoiceOn(v)
                    try { localStorage.setItem('pulso_nav_voice', v ? '1' : '0') } catch { /* noop */ }
                  }} />
                  🔊 Voz
                </label>
              </div>
            )}
            {/* Deporte elegido (A1): el join viejo de antes de grabar se
                quitó; la elección se hace en Elegir y aquí solo se ve
                y se cambia. */}
            <div className="flex min-h-[48px] items-center justify-between gap-2 rounded-[20px] border-[1.5px] border-base-300 bg-base-200 px-4 py-1">
              <p className="min-w-0 truncate font-sora text-base font-extrabold text-base-content">{autoMode ? 'Automático' : sport}<span className="pulso-text-soft text-xs font-semibold"> · {autoMode ? 'por velocidad' : sport === 'Caminata' ? 'hasta 9 km/h' : sport === 'Correr' ? 'hasta 21 km/h' : 'hasta 54 km/h'}</span></p>
              <button type="button" className="pulso-primary-text min-h-[44px] shrink-0 px-2 text-sm font-bold underline" onClick={() => setChosen(false)}>Cambiar</button>
            </div>
            {error && <p className="alert alert-error py-2 text-sm">{error}</p>}
            {/* Etapa 2 ronda 1: «Iniciar» ANTES de Dibujar ruta y
                fijo al pie de la hoja (sticky): completo sin scroll
                en hoja media, con o sin guía/aviso de ahorro. */}
            {onDrawRoute && (
              <button type="button" onClick={onDrawRoute} className="pulso-press min-h-[44px] w-full rounded-full border-[1.5px] border-base-300 bg-base-200 px-4 text-sm font-black text-base-content">🗺️ Dibujar ruta</button>
            )}
            <div className="sticky bottom-0 z-10 -mx-4 bg-base-100 px-4 pb-2 pt-1">
              <button type="button" className="btn btn-primary btn-lg min-h-[56px] w-full text-lg font-bold shadow-lg" disabled={starting} onClick={start}>▶ Iniciar grabación GPS</button>
            </div>
            <BatterySaverBanner />
            <button type="button" className="pulso-text-soft min-h-[44px] w-full py-2 text-center text-sm font-semibold" aria-pressed={!animOn} onClick={toggleAnim}>{animOn ? 'Desactivar animación' : 'Animación desactivada · tocar para activar'}</button>
            <button type="button" className="pulso-text-soft min-h-[44px] w-full text-center text-sm font-semibold underline" onClick={onShowManual ?? onCancel} title="Ir a Perfil › Entrenamiento">Registrar manual</button>
            <details className="rounded-[20px] border-[1.5px] border-base-300 bg-base-200 px-4 py-1">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-bold text-base-content">Opciones</summary>
              <div className="space-y-3 pb-3">
            <label className="flex items-center gap-2 text-sm font-semibold text-base-content">
              <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={autoMode} onChange={(e) => setAutoModeBoth(e.target.checked)} />
              Detección automática de deporte
            </label>
            {autoMode && (
              <p className="pulso-text-soft text-xs">Por tu velocidad sostenida, empezando por {sport}.</p>
            )}
            <p className="pulso-text-soft text-xs">Topes: Caminata 9 · Correr 21 · Ciclismo 54 km/h. Más rápido, la distancia no se suma.</p>
            {sport !== 'Ciclismo' && (
              <label className="flex items-center gap-2 text-sm font-semibold text-base-content">
                <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={stepsOn} onChange={(e) => setStepsOn(e.target.checked)} />
                {'Contar mis pasos'}
              </label>
            )}
            {isNative() ? (
              <div className="space-y-2 rounded-box bg-primary/10 p-2 text-xs text-base-content">
                <p className="font-semibold">El GPS sigue con la pantalla apagada si la ubicación es «Permitir todo el tiempo».</p>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    Pasos de hoy (Health Connect): {hcState === 'ok' && hcSteps !== null ? `${hcSteps.toLocaleString('es-MX')} pasos` : '—'}
                  </span>
                  <button
                    className="btn btn-primary btn-xs shrink-0"
                    disabled={hcState === 'loading'}
                    onClick={() => void loadTodaySteps()}
                  >
                    {hcState === 'loading' ? 'Leyendo…' : 'Ver mis pasos'}
                  </button>
                </div>
                {hcMsg && <p className="pulso-text-soft">{hcMsg}</p>}
                {hcState === 'unavailable' && (
                  <button className="text-xs font-bold underline" onClick={() => void openHealthConnectSettings()}>Abrir ajustes de Health Connect</button>
                )}
                <p className="pulso-text-soft">Vienen de Samsung Health / Google Fit vía Health Connect.</p>
              </div>
            ) : (
              <p className="rounded-box bg-base-200 p-2 text-xs pulso-text-soft">
                Los pasos se cuentan solo con la app abierta en la web.
              </p>
            )}
              </div>
            </details>
          </div>
        )}

      {(status === 'recording' || status === 'paused') && (
        <div className="space-y-3">
          {/* T1b (H1/H2b) + etapa 2 ronda 1: en media o expandida
              la tarjeta de estadísticas vive AQUÍ, primera en la
              sección de grabando, y Pausar/Terminar van justo
              después, ANTES de la caja de navegación de la ruta
              guía: con guía, los controles quedaban enterrados
              tras la caja. La guía (giros, voz, fuera de ruta)
              sigue completa debajo, sin perder nada. Contraída,
              la tarjeta flota sobre el mapa. */}
          {sheet !== 'collapsed' && statsCard}
          {/* Etapa 2 ronda 1: Pausar/Terminar antes de la caja de
              guía y fijos al pie de la hoja al desplazar (sticky):
              visibles sin scroll grabando, también con ruta guía. */}
          <div className="sticky bottom-0 z-10 -mx-4 flex gap-2 bg-base-100 px-4 pb-2 pt-1">
            {status === 'recording'
              ? <button type="button" className="btn btn-primary min-h-[64px] flex-1 text-xl font-black shadow-lg" onClick={pause}>Pausar</button>
              : <button type="button" className="btn btn-primary min-h-[64px] flex-1 text-xl font-black shadow-lg" onClick={resume}>Reanudar</button>}
            <button type="button" className="btn btn-outline min-h-[64px] flex-1 text-lg font-black" onClick={finish}>Terminar</button>
          </div>
          {guide && nav && (
            <div className="space-y-1.5 rounded-2xl bg-night p-2.5 text-white shadow-md">
              <p className="text-lg font-black leading-tight">{nav.instruction}</p>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/20">
                <div className="h-full rounded-full bg-pulso" style={{ width: `${nav.progressPct}%` }} />
              </div>
              <p className="text-sm font-semibold text-white/85">
                {nav.progressKm.toFixed(2)} km de {nav.totalKm.toFixed(1)} km · faltan {nav.remainingKm.toFixed(2)} km ({Math.round(nav.progressPct)}%)
              </p>
              {nav.nextTurn && !nav.completed && !nav.offRoute && (
                <p className="text-sm text-teal">
                  Próximo giro: {nav.nextTurn.direction === 'vuelta' ? 'da la vuelta' : `a la ${nav.nextTurn.direction}`} en {formatDistM(nav.nextTurn.distanceM)}
                </p>
              )}
              {nav.offRoute && (
                <div className="space-y-2 rounded-xl bg-amber-400/20 p-2">
                  <p className="text-sm font-bold text-amber-200">Estás a {Math.round(nav.distToRouteM)} m de la ruta. Sigue la línea lila en el mapa.</p>
                  <button type="button" className="btn btn-primary w-full" onClick={() => setFocusKey((k) => k + 1)}>📍 Volver a la ruta</button>
                </div>
              )}
              <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-white/85">
                <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={voiceOn} onChange={(e) => {
                  const v = e.target.checked
                  setVoiceOn(v)
                  try { localStorage.setItem('pulso_nav_voice', v ? '1' : '0') } catch { /* noop */ }
                  if (!v) { try { window.speechSynthesis?.cancel() } catch { /* noop */ } }
                }} />
                🔊 Indicaciones por voz
              </label>
            </div>
          )}
          {sport !== 'Ciclismo' && (
            <div className="rounded-box bg-base-200 p-2 text-center">
              <p className="text-lg font-black tabular-nums">{steps.toLocaleString('es-MX')} pasos</p>
              <p className="text-xs pulso-text-soft">
                {stepsSource === 'system' ? 'Del sistema · sigue con pantalla apagada'
                  : stepsSource === 'health' ? 'De Health Connect'
                  : stepsState === 'counting' ? 'Sensor · estimado, app abierta'
                  : stepsState === 'denied' ? 'Sin permiso de sensor; el GPS sigue normal.'
                  : stepsState === 'unsupported' ? 'Sin sensor de pasos; el GPS sigue normal.'
                  : stepsOn ? 'Contador de pasos activado' : 'Contador de pasos apagado'}
              </p>
            </div>
          )}
          {/* Cambiar de deporte sin detener (A2): el tope de velocidad
              cambia en el siguiente fix; el tiempo, la distancia y la
              ruta se conservan (ver changeSport). Tocar un deporte
              pasa a MANUAL: fija ese deporte y apaga la detección. */}
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-xs font-bold pulso-text-soft">Deporte:</span>
            <div className="join flex-1" role="radiogroup" aria-label="Cambiar de deporte sin detener">
              {(['Caminata', 'Correr', 'Ciclismo'] as const).map((s) => (
                <button key={s} type="button" onClick={() => manualChangeSport(s)} aria-pressed={sport === s}
                  className={`join-item btn min-h-[44px] flex-1 ${sport === s ? 'btn-primary' : 'btn-ghost'}`}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          {/* Interruptor de detección automática (A2): encender = auto
              con el deporte actual como punto de partida; apagar =
              manual. */}
          <label className="flex items-center gap-2 text-sm font-semibold text-base-content">
            <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={autoMode} onChange={(e) => setAutoModeBoth(e.target.checked)} />
            Detección automática de deporte
          </label>
          {autoMode && !confirmedSport && (
            <p className="text-center text-xs font-semibold pulso-text-soft">Detectando tu deporte por tu velocidad… mientras tanto no se descarta distancia.</p>
          )}
          {autoMode && confirmedSport && (
            <p className="text-center text-xs font-semibold pulso-text-soft">Detectado: {confirmedSport} ✓ (puedes cambiarlo arriba; eso pasa a manual).</p>
          )}
          {/* Zona de duda 15–20 km/h (A2): la app NO adivina; solo
              cambia al confirmarse con un toque. */}
          {sportSuggestion && status === 'recording' && (
            <div className="space-y-2 rounded-[20px] border-[1.5px] border-base-300 bg-base-200 p-4 shadow-sm">
              <p className="font-sora text-base font-extrabold text-base-content">Vas a ~{suggestKmh ?? '—'} km/h — ¿qué estás haciendo?</p>
              <p className="text-xs pulso-text-soft">Entre 15 y 20 km/h no se distingue correr de ir en bici. Toca para confirmar; hasta entonces sigues como {sport}.</p>
              <div className="flex gap-2">
                <button type="button" className="btn btn-primary flex-1" onClick={() => confirmSuggestion('Ciclismo')}>Es ciclismo</button>
                <button type="button" className="btn btn-secondary flex-1" onClick={() => confirmSuggestion('Correr')}>Sigo en carrera</button>
              </div>
            </div>
          )}
          <p className="pulso-primary-text text-center text-sm font-semibold">{status === 'paused' ? 'Pausado' : isNative() ? 'Grabando · puedes apagar la pantalla' : 'Grabando · no cierres la app'}</p>
          {autoPaused && status === 'recording' && (
            <p className="alert alert-warning py-2 text-center text-sm">⏸ Parece que estás parado — GPS en pausa automática. La distancia no se suma hasta que te muevas de verdad. El tiempo sigue corriendo.</p>
          )}
          {speedWarning && status === 'recording' && (
            <p className="alert alert-warning py-2 text-center text-sm font-semibold">
              {sport === 'Ciclismo'
                ? 'Vas a más de 54 km/h — baja la velocidad para que la distancia se sume.'
                : sport === 'Correr'
                  ? 'Vas demasiado rápido para Correr — cambia a Ciclismo.'
                  : 'Vas demasiado rápido para Caminata — cambia a Correr o Ciclismo.'}
            </p>
          )}
          {error && <p className="alert alert-warning py-2 text-sm">{error}</p>}
          {/* A3d: opciones de la hoja, solo con filas FUNCIONALES,
              como sección ABIERTA (T1b: ya no es <details>
              colapsado). Compartir ubicación = el interruptor de
              arriba («Que se me vea entrenando ahora»); añadir ruta
              = la guía de ruta (si no hay guía, se dice dónde
              elegirla); navegación = la caja de guía + indicaciones
              por voz de arriba (solo con guía). NO hay «Añadir un
              sensor» (no existe integración Bluetooth en PULSO) ni
              «Live Segments» ni avisos de audio (no existen): no se
              implementan ni se muestran como botones muertos. */}
          <details className="rounded-[20px] border-[1.5px] border-base-300 bg-base-200 px-4 py-1">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-bold text-base-content">Opciones de grabación</summary>
            <div className="pulso-text-soft space-y-1 pb-3 text-sm">
              <p>Ubicación en vivo: interruptor arriba en esta hoja.</p>
              {guide ? <p>Ruta guía: «{guide.name}» en lila; giros arriba.</p> : <p>Ruta guía: elígela en Explorar → Rutas.</p>}
            </div>
          </details>
        </div>
      )}

      {status === 'done' && (
        <div className="space-y-3">
          {!savedDone && (<>
          <h4 className="font-bold text-base-content">Resumen de tu {sport.toLowerCase()}</h4>
          <div className="stats stats-horizontal w-full bg-base-200 shadow-xs">
            <div className="stat place-items-center px-2 py-2 text-center"><div className="stat-title pulso-text-soft text-[11px] font-bold uppercase">Tiempo</div><div className="stat-value font-sora text-3xl font-extrabold tabular-nums">{mm}:{ss}</div></div>
            <div className="stat place-items-center px-2 py-2 text-center"><div className="stat-title pulso-text-soft text-[11px] font-bold uppercase">Distancia</div><div className="stat-value font-sora text-3xl font-extrabold tabular-nums">{distanceKm.toFixed(2)}</div><div className="stat-desc pulso-text-soft">km</div></div>
            <div className="stat place-items-center px-2 py-2 text-center"><div className="stat-title pulso-text-soft text-[11px] font-bold uppercase">{sport === 'Ciclismo' ? 'Velocidad' : 'Ritmo'}</div><div className="stat-value font-sora text-3xl font-extrabold tabular-nums">{sport === 'Ciclismo' ? speedValue : paceMinKm(distanceKm, minutes)}</div><div className="stat-desc pulso-text-soft">{sport === 'Ciclismo' ? 'km/h' : 'min/km'}</div></div>
          </div>
          {steps > 0 && <p className="pulso-text-soft text-center text-sm font-semibold">{steps.toLocaleString('es-MX')} pasos</p>}
          </>)}
          <button type="button" className="btn btn-primary min-h-[56px] w-full text-lg font-black" disabled={saving || savedDone} onClick={() => void saveWorkout()}>
            {savedDone ? 'Guardado ✓' : saving ? 'Guardando…' : 'Guardar entrenamiento'}
          </button>
          {savedDone && (
            <button type="button" className="btn btn-primary min-h-[44px] w-full" onClick={resetToIdle}>
              Nueva grabación
            </button>
          )}
          <button type="button" className="pulso-text-soft min-h-[44px] w-full text-center text-sm font-semibold underline disabled:opacity-40" disabled={saving || savedDone} onClick={() => { if (saving || savedDoneRef.current) return; resetToIdle() }}>
            Descartar y volver a grabar
          </button>
        </div>
      )}

      {/* Secciones de Entrenar dentro de la hoja (las pasa Train):
          solo la tarjeta de publicar tras guardar GPS. */}
      {children}
      </div>
      </MapBottomSheet>
      {/* Elegir a pantalla completa (etapa 2): filas con tokens
          en ambos temas, un toque elige y deja lista la vista
          previa en la hoja; NO arranca el GPS directo. */}
      {elegirOpen && (
        <div className="absolute inset-0 z-30 overflow-y-auto bg-base-100">
          <div className="mx-auto w-full max-w-xl space-y-3 px-4 pb-6" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 16px)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-sora text-lg font-extrabold text-base-content">¿Qué vas a entrenar?</p>
              {headerActions}
            </div>
            {([
              { key: 'auto', name: 'Automático', sub: 'Lo detecta por tu velocidad', Icon: IconCompass },
              { key: 'Caminata', name: 'Caminata', sub: 'Hasta 9 km/h', Icon: IconWalk },
              { key: 'Correr', name: 'Correr', sub: 'Hasta 21 km/h', Icon: IconRun },
              { key: 'Ciclismo', name: 'Ciclismo', sub: 'Hasta 54 km/h', Icon: IconBike },
            ] as const).map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => { if (c.key === 'auto') chooseAuto(); else chooseSport(c.key) }}
                className="pulso-press flex min-h-[72px] w-full items-center gap-3 rounded-[20px] border-[1.5px] border-base-300 bg-base-200 px-4 py-3 text-left shadow-sm"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-content" aria-hidden="true"><c.Icon className="h-6 w-6" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block font-sora text-lg font-extrabold text-base-content">{c.name}</span>
                  <span className="pulso-text-soft block text-sm font-semibold">{c.sub}</span>
                </span>
                <span className="pulso-text-soft text-2xl" aria-hidden="true">›</span>
              </button>
            ))}
            <p className="pulso-text-soft text-center text-xs">Si vas más rápido que tu deporte, la distancia no se suma. Entre 15 y 20 km/h, Automático te pregunta.</p>
            <button type="button" className="pulso-text-soft min-h-[44px] w-full text-center text-sm font-semibold underline" onClick={() => { if (onShowManual) { onShowManual(); return } setChosen(true); onCancel() }} title="Ir a Perfil › Entrenamiento">Registrar manual</button>
          </div>
        </div>
      )}
      {/* Cuenta atrás (spec 2026-12-27): overlay a pantalla
          completa sobre Entrenar, como la maqueta aprobada. El
          primer fix ya se pidió en paralelo; el reloj arranca en
          «¡Vamos!». Cancelar (o atrás) aborta sin guardar nada. */}
      {countdown !== null && (
        <div className="pulso-countdown absolute inset-0 z-40 flex flex-col items-center justify-center px-7 text-center text-white" role="dialog" aria-modal="true" aria-label="Cuenta atrás para empezar a grabar">
          <p className="text-sm font-black uppercase tracking-[0.18em] text-[#FFC7DD]">{autoMode ? 'Automático' : sport} · GPS preparándose</p>
          {countdown === 'buscando' ? (
            <>
              <p className="pulso-countdown-num font-sora text-5xl font-black" aria-live="polite">Buscando GPS…</p>
              <p className="mt-2 text-[15px] leading-relaxed text-[#F6DCE8]">En cuanto haya señal empezamos. Sal al aire libre si tarda.</p>
            </>
          ) : (
            <>
              <p key={countdown} className={`pulso-countdown-num font-sora font-black leading-[1.05] ${countdown === 0 ? 'whitespace-nowrap text-[64px]' : 'text-[150px]'}`} aria-live="polite">{countdown === 0 ? '¡Vamos!' : countdown}</p>
              <p className="mt-2 text-[15px] leading-relaxed text-[#F6DCE8]">Prepárate. Si cancelas, no se guarda nada.</p>
            </>
          )}
          <button type="button" autoFocus className="mt-7 rounded-full border-[1.5px] border-white/55 px-7 py-3 text-base font-black text-white" onClick={cancelCountdown}>Cancelar</button>
        </div>
      )}
      {/* Celebración al guardar (spec 2026-12-27): solo tras
          guardar bien; la ruta real se dibuja en rosa. Saltable
          por toque o botón y se cierra sola; al cerrarse sigue la
          tarjeta de publicar, como siempre. */}
      {celebrate && (
        <div className="pulso-celebrate absolute inset-0 z-40 flex cursor-pointer flex-col items-center justify-center px-7 text-center text-white" role="dialog" aria-modal="true" aria-label="Actividad guardada" onClick={closeCelebration}>
          <div className="pulso-confetti" aria-hidden="true">
            {confetti.map((c, i) => (
              <i key={i} style={{ left: c.left, animationDelay: c.delay, background: c.color }} />
            ))}
          </div>
          <svg className="pulso-celebrate-route w-[280px] max-w-[88%]" viewBox="0 0 300 170" aria-hidden="true">
            <path d={celebrateRoute.d} pathLength={100} fill="none" stroke="#F06292" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx={celebrateRoute.start.x} cy={celebrateRoute.start.y} r="9" fill="#5FD0A5" />
            <circle cx={celebrateRoute.end.x} cy={celebrateRoute.end.y} r="9" fill="#FFD166" />
          </svg>
          <h3 className="mt-4 font-sora text-4xl font-black">¡Buen trabajo!</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-[#F6DCE8]">
            {distanceKm.toFixed(2)} km en {mm}:{ss} · {sport === 'Ciclismo' ? `velocidad ${speedValue} km/h` : `ritmo ${paceMinKm(distanceKm, minutes)}`}
            <br />Tu ruta ya quedó guardada.
          </p>
          <button type="button" autoFocus className="mt-6 rounded-[18px] bg-white px-8 py-4 text-[17px] font-black text-[#A11C57]" onClick={closeCelebration}>Ver detalle</button>
          <p className="mt-4 text-xs text-[#E9BFD2]">Toca la pantalla para seguir · se puede saltar</p>
        </div>
      )}
    </div>
  )
}
