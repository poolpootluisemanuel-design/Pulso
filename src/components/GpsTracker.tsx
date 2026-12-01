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
import LiveTrainingToggle from './LiveTrainingToggle'
import MapBottomSheet from './MapBottomSheet'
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

/** Grabar con GPS: tiempo, distancia, ritmo, ruta, pausa y reanudar.
 *  Usa la API de geolocalización del navegador. Pide permiso de ubicación:
 *  sin permiso, muestra el mensaje y no graba.
 *  La grabación en curso se guarda en localStorage mientras graba, así
 *  sobrevive al cambiar de pestaña (Train ya no se desmonta) y a recargar:
 *  al volver queda en pausa, lista para reanudar donde iba.
 *  Con `guide` (ruta recomendada elegida en Rutas), la ruta
 *  se dibuja como línea teal punteada de referencia mientras grabas. */
export default function GpsTracker({ profile, onSave, onCancel, onProgress, guide, onClearGuide, children, sheetState, onSheetStateChange, headerActions }: { profile?: Profile; onSave: (r: GpsResult) => void | Promise<void>; onCancel: () => void; onProgress?: (p: GpsProgress) => void; guide?: RecommendedRoute | null; onClearGuide?: () => void
  /** Contenido extra al final de la hoja (Train lo usa para el
   *  resumen, el plan del coach, el registro manual, el historial y
   *  la importación: todo vive dentro de la hoja inferior). */
  children?: ReactNode
  /** Estado de la hoja controlado por Train (contraída ~76 px /
   *  media 42% / expandida 85%, como en Sesiones → Mapa). Sin él,
   *  la hoja se controla sola y empieza en media. */
  sheetState?: SheetState
  onSheetStateChange?: (s: SheetState) => void
  /** Acciones en la pastilla flotante del mapa (Train pone ahí el
   *  interruptor de tema claro/oscuro). */
  headerActions?: ReactNode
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
  // Posición actual aceptada (ya pasó el filtro anti-deriva): es la
  // que usa la navegación guiada, para no dar indicaciones con saltos.
  const [currentPos, setCurrentPos] = useState<Point | null>(saved?.points?.length ? saved.points[saved.points.length - 1] : null)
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
    const maxSpeedMs = sportRef.current === 'Ciclismo' ? 15 : sportRef.current === 'Correr' ? 6 : 2.5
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
    jumpDiscardsRef.current = 0
    speedDiscardsRef.current = 0
    setSpeedWarning(false)
    stillWindowDistKm.current += d
    setCurrentPos(next)
    setDistanceKm((km) => km + d)
    setPoints((pts) => [...pts, next])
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
  function acceptFirstFix(lat: number, lng: number, accuracy: number, onOk: (p: Point) => void) {
    if (accuracy > 25) {
      setError(`Señal GPS muy débil (precisión ±${Math.round(accuracy)} m). Sal al aire libre, espera unos segundos y vuelve a tocar Iniciar.`)
      return
    }
    onOk({ lat, lng })
  }

  // Primera posición: en nativo con el plugin de Capacitor, en web con
  // el navegador. Si no hay GPS, se avisa (no se inventa un punto).
  function requestFirstFix(onOk: (p: Point) => void, onFail: () => void) {
    if (isNative()) {
      void getNativeCurrentPosition().then((p) => {
        if (!p) { onFail(); return }
        acceptFirstFix(p.lat, p.lng, p.accuracy, onOk)
      })
      return
    }
    if (!('geolocation' in navigator)) {
      setError('Este teléfono o navegador no tiene GPS disponible. Usa el registro manual.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => acceptFirstFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, onOk),
      onFail,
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
      () => setError('No diste permiso de ubicación. Pulso la ubicación para este sitio y vuelve a intentar.'),
    )
  }

  function start() {
    setError('')
    // Permiso del sensor de pasos: se pide con el toque (gesto del
    // usuario). No bloquea el GPS: si lo niegan, solo no hay pasos.
    if (stepsOn && sport !== 'Ciclismo') void requestMotionPermission()
    requestFirstFix(
      (p) => {
        // Arranque nuevo: el reloj empieza de cero.
        startedAtRef.current = Date.now()
        pausedTotalRef.current = 0
        pausedAtRef.current = null
        setSeconds(0)
        setPoints([p])
        setCurrentPos(p)
        setStatus('recording')
        startWatch(p)
        void initStepSession()
      },
      () => setError('No diste permiso de ubicación. Pulso la ubicación para este sitio y vuelve a intentar.'),
    )
  }

  function finish() {
    stopWatch()
    stopStepSession()
    setStatus('done')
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
  // Si vienes de una ruta recomendada, su trazado sale en teal
  // punteado como guía para seguirlo.
  const routeMarkers = points.length > 0 ? [
    { key: 'inicio', lat: points[0].lat, lng: points[0].lng, emoji: '🟢', color: '#14B8A6', popupHtml: '<b>Inicio</b>' },
    ...(points.length > 1 ? [{ key: 'ahora', lat: points[points.length - 1].lat, lng: points[points.length - 1].lng, emoji: '📍', color: '#E63946', popupHtml: '<b>Estás aquí</b>' }] : []),
  ] : []
  const routeMap = (
    <Suspense fallback={<div className="flex h-full items-center justify-center bg-[#EFEAE2] text-sm font-bold text-night">🗺️ Cargando mapa…</div>}>
      <MapView
        center={points.length > 0 ? points[points.length - 1] : guide ? guide.points[0] : undefined}
        points={points}
        guidePoints={guide?.points}
        markers={routeMarkers}
        follow
        focus={nav?.nearestPoint}
        focusKey={focusKey}
        defaultBasemap={guide?.zone === 'Isla Mujeres' ? 'satellite' : 'dark'}
        offlineNote="📶 Sin internet: el mapa no carga las calles, pero tu ruta se sigue grabando con GPS."
        immersive
      />
    </Suspense>
  )

  // Hoja inferior (T2): la misma hoja de Sesiones → Mapa, con sus 3
  // estados (contraída ~76 px / media 42% / expandida 85%, en
  // escritorio panel lateral de ~380 px). En contraída sigue
  // visible el progreso en vivo (tiempo · distancia), para no
  // perder la grabación de vista. El estado lo controla Train
  // (lo sube a expandida al guardar, para mostrar la tarjeta de
  // publicar); sin control, la hoja se maneja sola.
  const [innerSheet, setInnerSheet] = useState<SheetState>('medium')
  const sheet = sheetState ?? innerSheet
  function setSheet(next: SheetState) {
    if (onSheetStateChange) onSheetStateChange(next)
    else setInnerSheet(next)
  }
  const gpsBadge = status === 'recording'
    ? { cls: 'badge-error', label: '● Grabando' }
    : status === 'paused'
      ? { cls: 'badge-warning', label: '⏸ Pausado' }
      : status === 'done'
        ? { cls: 'badge-success', label: '✓ Terminado' }
        : { cls: 'badge-success', label: 'GPS listo' }
  const collapsedTitle = status === 'recording' || status === 'paused'
    ? `⏱ ${mm}:${ss} · ${distanceKm.toFixed(2)} km · ${sport}`
    : status === 'done'
      ? 'Resumen listo · toca para guardar'
      : 'Grabar con GPS'

  // Mapa protagonista a pantalla completa + hoja inferior (ver
  // docs/fix-entrenar-limpio.md y el patrón de Sesiones → Mapa):
  // el contenedor es fixed y llega hasta encima de la navegación +
  // el dock de música (que quedan visibles y funcionales por
  // encima), así la hoja nunca tapa la barrita de música. Con GPS
  // grabando, la barrita de GPS se apila encima de la música y el
  // contenedor reserva también esos 52 px (variante -gps, igual
  // que en Sesiones). El mapa real no se toca: solo cambia el
  // layout que lo contiene (MapView immersive llena el área).
  return (
    <div className={`pulso-map-immersive ${(status === 'recording' || status === 'paused') ? 'pulso-map-immersive-gps' : ''}`}>
      <div className="relative min-h-0 flex-1">
        {routeMap}
        {/* Pastilla flotante: título + estado del GPS. Misma idea que
            la pastilla de Sesiones → Mapa. Fase 1: el interruptor de
            tema ya NO va aquí (estaba escondido); ahora vive en el
            encabezado de la hoja inferior (ver `header` abajo). */}
        <div className="absolute left-2 right-2 z-20 flex items-start justify-between gap-2" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-base-100/95 px-3 py-2 text-sm font-black text-base-content shadow-lg">🏃 Entrenar</span>
            <span className={`badge ${gpsBadge.cls} gap-1.5 py-3 px-3 font-semibold shadow-lg`}>{gpsBadge.label}</span>
          </div>
        </div>
      </div>
      <MapBottomSheet
        dock
        title="Entrenar"
        count={0}
        collapsedTitle={collapsedTitle}
        state={sheet}
        onStateChange={setSheet}
        sheetClassName="bg-base-100"
        header={(
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-black text-base-content">Grabar con GPS</p>
            <div className="flex items-center gap-2">
              <span className={`badge ${gpsBadge.cls} gap-1.5 font-semibold`}>{gpsBadge.label}</span>
              {/* Fase 1 (spec §4.2): el interruptor Claro/Oscuro de
                  Train vive aquí, visible en el encabezado de la
                  hoja, no en la pastilla del mapa. */}
              {headerActions}
            </div>
          </div>
        )}
      >
      <div className="space-y-3 pb-1">
        {status === 'idle' && (
          <p className="text-sm text-base-content/60">Caminata, correr o ciclismo. Se guarda tu ruta, distancia y ritmo.</p>
        )}
        {profile && (
          <LiveTrainingToggle
            profileId={profile.id}
            profileName={profile.name}
            sport={sport}
            isRecording={status === 'recording'}
            position={currentPos}
          />
        )}
        {guide && (
          <p className="flex items-center justify-between gap-2 rounded-box bg-primary/10 p-2 text-sm font-semibold text-base-content">
            <span>🗺️ Siguiendo ruta: {guide.name} — sigue la línea teal punteada.</span>
            {onClearGuide && <button className="shrink-0 text-xs underline" onClick={onClearGuide}>Quitar guía</button>}
          </p>
        )}

        {status === 'idle' && (
          <div className="space-y-3">
            {guide && (
              <div>
                <p className="mt-1 text-center text-xs text-base-content/60">La línea teal es la ruta recomendada ({routeDistanceKm(guide).toFixed(1)} km aprox.). Tu recorrido se dibuja en rojo encima. Al iniciar te diré cuándo girar y cuánto falta.</p>
                <label className="mt-2 flex items-center justify-center gap-2 text-sm font-semibold text-base-content">
                  <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={voiceOn} onChange={(e) => {
                    const v = e.target.checked
                    setVoiceOn(v)
                    try { localStorage.setItem('pulso_nav_voice', v ? '1' : '0') } catch { /* noop */ }
                  }} />
                  🔊 Indicaciones por voz
                </label>
              </div>
            )}
            {/* Selector de deporte (maqueta: join + btn de DaisyUI).
                También se puede cambiar en plena grabación (abajo). */}
            <div className="join w-full" role="radiogroup" aria-label="Deporte">
              {(['Caminata', 'Correr', 'Ciclismo'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSport(s)} aria-pressed={sport === s}
                  className={`join-item btn flex-1 ${sport === s ? 'btn-primary' : 'btn-ghost'}`}>
                  {s}
                </button>
              ))}
            </div>
            <p className="text-center text-xs text-base-content/60">Caminata hasta 9 km/h · Correr hasta 20 km/h · Ciclismo hasta 50 km/h. Si vas más rápido que tu deporte, la distancia no se suma.</p>
            {sport !== 'Ciclismo' && (
              <label className="flex items-center gap-2 text-sm font-semibold text-base-content">
                <input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={stepsOn} onChange={(e) => setStepsOn(e.target.checked)} />
                {isNative() ? '👣 Contar mis pasos (contador del sistema)' : '👣 Contar mis pasos con el sensor del teléfono'}
              </label>
            )}
            {isNative() ? (
              <div className="space-y-2 rounded-box bg-primary/10 p-2 text-xs text-base-content">
                <p className="font-semibold">📱 App instalada: el GPS sigue grabando aunque apagues la pantalla (dale a la ubicación "Permitir todo el tiempo").</p>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    👣 Pasos de hoy (Health Connect): {hcState === 'ok' && hcSteps !== null ? `${hcSteps.toLocaleString('es-MX')} pasos` : '—'}
                  </span>
                  <button
                    className="btn btn-primary btn-xs shrink-0"
                    disabled={hcState === 'loading'}
                    onClick={() => void loadTodaySteps()}
                  >
                    {hcState === 'loading' ? 'Leyendo…' : 'Ver mis pasos'}
                  </button>
                </div>
                {hcMsg && <p className="text-base-content/70">{hcMsg}</p>}
                {hcState === 'unavailable' && (
                  <button className="text-xs font-bold underline" onClick={() => void openHealthConnectSettings()}>Abrir ajustes de Health Connect</button>
                )}
                <p className="text-base-content/70">Los pasos vienen de Samsung Health / Google Fit, si sincronizan con Health Connect. Con el móvil apagado ningún sensor cuenta nada.</p>
              </div>
            ) : (
              <p className="rounded-box bg-base-200 p-2 text-xs text-base-content/70">
                👣 Los pasos se cuentan solo mientras entrenas con la app abierta. En segundo plano o con el móvil apagado no se cuentan en la web; eso llega con la app nativa (Health Connect).
              </p>
            )}
            {error && <p className="alert alert-error py-2 text-sm">{error}</p>}
            <button type="button" className="btn btn-primary btn-lg w-full text-lg font-bold shadow-lg" onClick={start}>▶ Iniciar grabación GPS</button>
            <button type="button" className="w-full text-center text-sm text-base-content/60 underline" onClick={onCancel}>Ver registro manual</button>
          </div>
        )}

      {(status === 'recording' || status === 'paused') && (
        <div className="space-y-3">
          {guide && nav && (
            <div className="space-y-2 rounded-2xl bg-night p-3 text-white shadow-md">
              <p className="text-xl font-black leading-tight">{nav.instruction}</p>
              <div className="h-2 overflow-hidden rounded-full bg-white/20">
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
                  <p className="text-sm font-bold text-amber-200">Estás a {Math.round(nav.distToRouteM)} m de la ruta. Sigue la línea teal en el mapa.</p>
                  <button type="button" className="btn btn-primary w-full" onClick={() => setFocusKey((k) => k + 1)}>📍 Volver a la ruta</button>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm font-semibold text-white/85">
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
          {/* Estadísticas en vivo (maqueta: stats de DaisyUI). Fase 1:
              tamaños normalizados a la escala tipográfica (spec §3.2):
              etiquetas text-[11px], valores text-2xl. */}
          <div className="stats stats-horizontal w-full bg-base-200 shadow-xs">
            <div className="stat px-3 py-3 place-items-center text-center">
              <div className="stat-title text-[11px] font-bold uppercase tracking-wider">Tiempo</div>
              <div className="stat-value text-2xl font-extrabold tabular-nums">{mm}:{ss}</div>
              <div className="stat-desc">en movimiento</div>
            </div>
            <div className="stat px-3 py-3 place-items-center text-center">
              <div className="stat-title text-[11px] font-bold uppercase tracking-wider">Distancia</div>
              <div className="stat-value text-2xl font-extrabold tabular-nums">{distanceKm.toFixed(2)}</div>
              <div className="stat-desc">km</div>
            </div>
            <div className="stat px-3 py-3 place-items-center text-center">
              <div className="stat-title text-[11px] font-bold uppercase tracking-wider">{sport === 'Ciclismo' ? 'Velocidad' : 'Ritmo'}</div>
              <div className="stat-value text-2xl font-extrabold tabular-nums">{sport === 'Ciclismo' ? speedValue : paceValue}</div>
              <div className="stat-desc">{sport === 'Ciclismo' ? 'km/h' : 'min/km'}</div>
            </div>
          </div>
          {sport !== 'Ciclismo' && (
            <div className="rounded-box bg-base-200 p-2 text-center">
              <p className="text-xl font-black tabular-nums">👣 {steps.toLocaleString('es-MX')} pasos</p>
              <p className="text-xs text-base-content/60">
                {stepsSource === 'system' ? 'Pasos del sistema · contador del teléfono, sigue aunque apagues la pantalla'
                  : stepsSource === 'health' ? 'Pasos de Health Connect · del sistema, se actualiza cada poco'
                  : stepsState === 'counting' ? 'Contando con el sensor · estimado, solo con la app abierta'
                  : stepsState === 'denied' ? 'No diste permiso al sensor: el GPS sigue normal, sin pasos.'
                  : stepsState === 'unsupported' ? 'Tu navegador no da el sensor de pasos: el GPS sigue normal.'
                  : stepsOn ? 'Contador de pasos activado' : 'Contador de pasos apagado'}
              </p>
            </div>
          )}
          {/* Cambiar de deporte sin detener: el tope de velocidad cambia
              en el siguiente fix; el tiempo, la distancia y la ruta se
              conservan (ver changeSport). */}
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-xs font-bold text-base-content/60">Deporte:</span>
            <div className="join flex-1" role="radiogroup" aria-label="Cambiar de deporte sin detener">
              {(['Caminata', 'Correr', 'Ciclismo'] as const).map((s) => (
                <button key={s} type="button" onClick={() => changeSport(s)} aria-pressed={sport === s}
                  className={`join-item btn btn-sm flex-1 ${sport === s ? 'btn-primary' : 'btn-ghost'}`}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <p className="text-center text-sm font-semibold text-primary">{status === 'paused' ? '⏸ Pausado' : isNative() ? '● Grabando… puedes apagar la pantalla, el GPS sigue' : '● Grabando… no cierres la app'}</p>
          {autoPaused && status === 'recording' && (
            <p className="alert alert-warning py-2 text-center text-sm">⏸ Parece que estás parado — GPS en pausa automática. La distancia no se suma hasta que te muevas de verdad. El tiempo sigue corriendo.</p>
          )}
          {speedWarning && status === 'recording' && (
            <p className="alert alert-warning py-2 text-center text-sm font-semibold">
              {sport === 'Ciclismo'
                ? 'Vas a más de 50 km/h — baja la velocidad para que la distancia se sume.'
                : sport === 'Correr'
                  ? 'Vas demasiado rápido para Correr — cambia a Ciclismo.'
                  : 'Vas demasiado rápido para Caminata — cambia a Correr o Ciclismo.'}
            </p>
          )}
          <p className="text-center text-xs text-base-content/60">{isNative() ? 'En la app instalada el GPS sigue grabando con la pantalla apagada (servicio en primer plano). Con el móvil apagado sí se pausa todo.' : 'La pantalla se mantiene encendida mientras grabas, para que el GPS y la música no se pausen.'}</p>
          {error && <p className="alert alert-warning py-2 text-sm">{error}</p>}
          <div className="flex gap-2">
            {status === 'recording'
              ? <button type="button" className="btn btn-secondary flex-1 font-semibold" onClick={pause}>Pausar</button>
              : <button type="button" className="btn btn-primary flex-1 font-semibold" onClick={resume}>Reanudar</button>}
            <button type="button" className="btn btn-neutral flex-1 font-semibold" onClick={finish}>Terminar</button>
          </div>
        </div>
      )}

      {status === 'done' && (
        <div className="space-y-3">
          <h4 className="font-bold text-base-content">Resumen de tu {sport.toLowerCase()}</h4>
          <p className="text-sm text-base-content/70">Tiempo: {mm}:{ss} · Distancia: {distanceKm.toFixed(2)} km · Ritmo: {paceMinKm(distanceKm, minutes)}{steps > 0 ? ` · Pasos: ${steps.toLocaleString('es-MX')}` : ''}</p>
          <button type="button" className="btn btn-primary w-full" disabled={saving} onClick={() => { if (saving) return; setSaving(true); void Promise.resolve(onSave({ sport, durationMin: Math.max(1, Math.round(minutes)), distanceKm: Math.round(distanceKm * 100) / 100, route: points, steps: steps > 0 ? steps : undefined })).finally(() => setSaving(false)) }}>
            {saving ? 'Guardando…' : 'Guardar entrenamiento'}
          </button>
          <button type="button" className="w-full text-center text-sm text-base-content/60 underline" onClick={() => { setStatus('idle'); setSeconds(0); setDistanceKm(0); setPoints([]); setSteps(0); stepsRef.current = 0; startedAtRef.current = null; pausedTotalRef.current = 0; pausedAtRef.current = null }}>
            Descartar y volver a grabar
          </button>
        </div>
      )}

      {/* Secciones de Entrenar dentro de la hoja (las pasa Train):
          publicar, resumen, plan del coach, registro manual,
          historial e importación. Nada se elimina: solo cambia
          dónde se ve. */}
      {children}
      </div>
      </MapBottomSheet>
    </div>
  )
}
