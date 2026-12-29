import { lazy, Suspense, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Level, Profile, Rsvp, SessionItem } from '../lib/types'
import { LEVELS, SPORTS, ZONES } from '../lib/types'
import { cancelRsvp, createSession, joinSession, listRsvps } from '../lib/store'
import { subscribeLiveTrainers, type LiveTrainer } from '../lib/liveTraining'
import SessionChat from './SessionChat'
import { liveTrainersToMarkers } from './LiveTrainingLayer'
import { formatDate, todayLocalISO, weekdayName } from '../lib/utils'
import { PulsoBtn, PulsoCard, Field, inputCls, selectCls, Tag, Segmented } from './ui'
// El mapa (MapLibre, ~1 MB) solo se descarga cuando se abre la vista
// de mapa, no en la primera carga de la app.
const MapView = lazy(() => import('./MapView'))
import type { MapMarker } from './MapView'
import MapBottomSheet from './MapBottomSheet'
import type { SheetState } from './MapBottomSheet'
import { zoneCenter } from '../lib/routes'

const SPORT_EMOJI: Record<string, string> = {
  running: '🏃', caminata: '🚶', pádel: '🎾', padel: '🎾', crossfit: '💪',
  ciclismo: '🚴', surf: '🏄', natación: '🏊', gym: '🏋️', yoga: '🧘',
}
function sportEmoji(sport: string) {
  return SPORT_EMOJI[sport.toLowerCase()] || '🏅'
}

// El popup del mapa es HTML: se escapan los textos del usuario para
// que un título con < o " no rompa el marcador.
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Lo que SessionsTab expone a App para el botón atrás (T3.1):
 *  cómo cerrar el mapa inmersivo sin remontar. */
export interface SessionsBackHandle {
  /** Vuelve la vista a 'lista'; el borrador de crear, el chat
   *  abierto, los filtros y la caché de RSVP se conservan. */
  closeMap: () => void
  /** Hoja de chat abierta (Fase 3, spec §3.4): el chat es una hoja
   *  abierta y entra en el orden de atrás antes que el mapa. */
  hasChat: boolean
  /** Cierra la hoja de chat sin desmontar nada; Luis se queda en
   *  la lista de sesiones con filtros y RSVP intactos. */
  closeChat: () => void
}

export default function SessionsTab({ profile, sessions, onRefresh, createSignal = 0, onCreateConsumed, guest = false, onNeedAccount, gpsActive = false, active = true, onMapImmersiveChange, backButtonRef }: { profile: Profile; sessions: SessionItem[]; onRefresh: () => void; createSignal?: number; /** Pestaña visible: Sesiones queda montada oculta para no recargar el mapa; efectos vivos solo con active. */ active?: boolean; /** Consume la señal tras atenderla (auditor 1.0.19): sin esto, al remontar la pestaña la hoja/formulario saltaba solo. */ onCreateConsumed?: () => void; guest?: boolean; onNeedAccount?: () => void; gpsActive?: boolean; onMapImmersiveChange?: (active: boolean) => void; backButtonRef?: MutableRefObject<SessionsBackHandle | null> }) {
  const [showForm, setShowForm] = useState(false)
  // Maqueta final Fase 1: hoja inferior de distancia como primer
  // paso de crear sesión. La distancia se guarda en `notes` (la
  // columna ya existe en sessions; no hay campo distance_km ni se
  // toca la base). null = sesión sin distancia (pádel, yoga…).
  const [showDistance, setShowDistance] = useState(false)
  const [distanceKm, setDistanceKm] = useState<number | null>(5)
  // Valor anterior a abrir la hoja de distancia: Cancelar (también
  // desde «Cambiar») revierte a este valor (compuerta ronda 1).
  const [prevDistanceKm, setPrevDistanceKm] = useState<number | null>(5)
  function openDistance() { setPrevDistanceKm(distanceKm); setShowDistance(true) }
  function cancelDistance() { setDistanceKm(prevDistanceKm); setShowDistance(false) }

  // Lista desplegable desde arriba sobre el mapa (maqueta final):
  // se abre/cierra sin desmontar el mapa ni perder estado.
  const [topListOpen, setTopListOpen] = useState(false)
  // Creando la sesión (doble toque): el botón se deshabilita
  // mientras createSession está en vuelo.
  const [saving, setSaving] = useState(false)
  // El botón flotante "+ Crear" (App.tsx) abre el formulario de
  // crear: cada toque suma 1 a createSignal y aquí se abre el
  // formulario. Es el ÚNICO botón de crear en la lista (pulido
  // 1.0.19: antes había otro igual en el encabezado y se veían dos).
  // En modo invitado el FAB pide cuenta, como hacía el del
  // encabezado: crear sesión necesita cuenta.
  useEffect(() => {
    if (createSignal > 0) {
      // Consumir ANTES de actuar: la señal vuelve a 0 en App, así
      // al remontar la pestaña no se re-dispara y el FAB funciona
      // cada vez que se toca (auditor 1.0.19). El flujo Coaches →
      // crear sigue vivo: la señal llega al montar y se atiende
      // igual, una sola vez.
      onCreateConsumed?.()
      if (guest) onNeedAccount?.()
      else openDistance()
    }
  }, [createSignal, guest, onNeedAccount, onCreateConsumed, distanceKm])
  const [title, setTitle] = useState('')
  const [sport, setSport] = useState('Pádel')
  const [level, setLevel] = useState<Level | 'todos'>('todos')
  const [date, setDate] = useState(todayLocalISO())
  const [time, setTime] = useState('19:00')
  const [place, setPlace] = useState('')
  const [capacity, setCapacity] = useState('4')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [rsvps, setRsvps] = useState<Record<string, Rsvp[]>>({})
  // RSVP en carga / con error por sesión: mientras no llegan, la
  // lista desplegable no presenta «Cupo 0» ni «Me apunto» como
  // firmes (compuerta tester ronda 1).
  const [rsvpLoading, setRsvpLoading] = useState<Record<string, boolean>>({})
  const [rsvpError, setRsvpError] = useState<Record<string, boolean>>({})
  const rsvpRequested = useRef<Set<string>>(new Set())
  // Mensaje de join() venido de la lista sobre el mapa: se muestra
  // también dentro del inmersivo, donde el banner normal queda
  // tapado (compuerta tester ronda 1).
  const [msgInMap, setMsgInMap] = useState(false)
  // Chat de la sesión abierta (solo una a la vez).
  const [openChatId, setOpenChatId] = useState<string | null>(null)
  // Cancelar el lugar: primero se pide confirmación de un toque
  // (para no cancelar por accidente) y luego se hace con try/catch:
  // si falla, se avisa en vez de dejar creer que ya canceló.
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null)
  // Mapa en vivo: quién entrena ahora (opt-in, presencia efímera).
  const [liveTrainers, setLiveTrainers] = useState<LiveTrainer[]>([])
  const [showLive, setShowLive] = useState(true)
  // Vista Lista / Mapa y ubicación del lugar al crear la sesión.
  const [view, setView] = useState<'lista' | 'mapa'>('lista')
  // Una vez abierto, el mapa inmersivo queda montado y solo se
  // oculta con CSS al volver a Lista o cambiar de pestaña. Así no
  // repite estilo/tiles ni pierde centro, zoom o fondo elegido.
  const [mapMounted, setMapMounted] = useState(false)
  // Botón atrás (T3.1): cerrar el mapa es solo volver la vista a
  // 'lista'. Antes se remontaba SessionsTab y se perdían el borrador
  // de crear (que vive fuera del condicional de vista), el chat
  // abierto, los filtros y la caché de RSVP.
  // Fase 3 (spec §3.4, posición declarada antes de implementar): la
  // hoja de chat es una hoja abierta — se cierra con atrás ANTES que
  // el mapa inmersivo y antes de volver a la lista de sesiones
  // (slot `close-session-chat` en backButton.ts, patrón ref
  // existente). En la práctica el chat solo se abre desde la lista,
  // así que atrás con el chat abierto cierra el chat y Luis se
  // queda en la lista, sin remontar nada.
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      closeMap: () => { if (active) setView('lista') },
      hasChat: active && openChatId !== null,
      closeChat: () => { if (active) setOpenChatId(null) },
    }
    return () => { backButtonRef.current = null }
  }, [backButtonRef, openChatId, active])
  // Estado de la hoja inferior inmersiva (contraída / media /
  // expandida). Empieza en media, como antes.
  const [sheetState, setSheetState] = useState<SheetState>('medium')
  // Suscripción al mapa en vivo: solo en vista mapa.
  useEffect(() => {
    if (!active || view !== 'mapa') return
    return subscribeLiveTrainers(setLiveTrainers)
  }, [active, view])
  // Centro del mapa: GPS del usuario si ya dio permiso, si no su zona
  // (Isla Mujeres si es su zona), nunca siempre Cancún centro.
  const [gpsCenter, setGpsCenter] = useState<{ lat: number; lng: number } | null>(null)
  // Etapa 3: chips de zona centran el mapa (no existe filtro por
  // zona ni crear en otra zona: la sesión se crea en profile.zone).
  const [zoneFocus, setZoneFocus] = useState<string | null>(null)

  // Al abrir el mapa, intenta centrar en el GPS si el permiso ya está
  // concedido (sin preguntar de nuevo); si no, centra en su zona.
  function openMap() {
    setMapMounted(true)
    setView('mapa')
    if (!('geolocation' in navigator)) return
    const nav = navigator as Navigator & { permissions?: { query: (o: { name: string }) => Promise<{ state: string }> } }
    nav.permissions?.query({ name: 'geolocation' }).then(
      (res) => {
        if (res.state !== 'granted') return
        navigator.geolocation.getCurrentPosition(
          (pos) => setGpsCenter({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => undefined,
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
        )
      },
      () => undefined
    ).catch(() => undefined)
  }
  const [lat, setLat] = useState<number | null>(null)
  const [lng, setLng] = useState<number | null>(null)
  const [locBusy, setLocBusy] = useState(false)
  const [locMsg, setLocMsg] = useState('')

  async function loadRsvps(id: string) {
    setRsvpLoading((prev) => ({ ...prev, [id]: true }))
    try {
      const list = await listRsvps(id)
      setRsvps((prev) => ({ ...prev, [id]: list }))
      setRsvpError((prev) => ({ ...prev, [id]: false }))
    } catch {
      // Sin tumbar el flujo que la pidió (join, chat): la lista
      // desplegable muestra «No se pudo cargar» con reintento.
      rsvpRequested.current.delete(id)
      setRsvpError((prev) => ({ ...prev, [id]: true }))
    } finally {
      setRsvpLoading((prev) => ({ ...prev, [id]: false }))
    }
  }

  // Apuntarse: la MISMA lógica desde la lista y desde la lista
  // desplegable sobre el mapa (maqueta final Fase 1).
  async function join(s: SessionItem, fromMap = false) {
    if (guest) { onNeedAccount?.(); return }
    setErr(''); setMsg(''); setMsgInMap(fromMap)
    try {
      const st = await joinSession(s, profile.id)
      setMsg(
        st === 'confirmed'
          ? '¡Confirmado! Te esperamos.'
          : st === 'queued'
            ? 'Sin internet: tu lugar se confirmará al recuperar señal.'
            : 'Cupo lleno, quedaste en lista de espera. Revisa la app: si se libera un lugar, aparecerás como confirmado.'
      )
      await loadRsvps(s.id)
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No te pudiste apuntar.') }
  }

  // "Usar mi ubicación": guarda las coordenadas actuales del teléfono
  // como ubicación de la sesión. Es opcional: sin ella la sesión solo
  // sale en la lista, no en el mapa.
  function useMyLocation() {
    setErr(''); setLocMsg('')
    if (!('geolocation' in navigator)) {
      setErr('Este teléfono o navegador no tiene GPS disponible.')
      return
    }
    setLocBusy(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude)
        setLng(pos.coords.longitude)
        setLocMsg(`📍 Ubicación guardada: ${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}`)
        setLocBusy(false)
      },
      () => {
        setErr('No se pudo tomar tu ubicación. Revisa el permiso de ubicación para este sitio e inténtalo de nuevo.')
        setLocBusy(false)
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setErr(''); setMsg(''); setSaving(true)
    try {
      await createSession({
        title: title.trim(), sport, level, date, time,
        place: place.trim(), zone: profile.zone,
        capacity: Number(capacity) || 4,
        host_id: profile.id, host_name: profile.name,
        ...(distanceKm !== null ? { notes: `Distancia: ${distanceKm} km` } : {}),
        ...(lat !== null && lng !== null ? { lat, lng } : {}),
      })
      setMsg(`Sesión creada para ${weekdayName(date)} ${formatDate(date)}. ¡Compártela con tus compañeros!`)
      setTitle(''); setPlace(''); setLat(null); setLng(null); setLocMsg(''); setShowForm(false)
      // La siguiente sesión no hereda la distancia de esta.
      setDistanceKm(5); setPrevDistanceKm(5)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo crear la sesión.') }
    finally { setSaving(false) }
  }

  // Solo las sesiones con coordenadas aparecen en el mapa.
  const withCoords = sessions.filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number')
  const markers: MapMarker[] = withCoords.map((s) => {
    const list = rsvps[s.id]
    const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
    return {
      key: s.id,
      lat: s.lat as number,
      lng: s.lng as number,
      emoji: sportEmoji(s.sport),
      color: '#E63946',
      popupHtml: `<b>${esc(s.title)}</b><br>${esc(s.sport)} · ${esc(s.level)}<br>${esc(weekdayName(s.date))} ${esc(formatDate(s.date))} · ${esc(s.time)}<br>${esc(s.place)}<br>Cupo ${list ? confirmed : '…'}/${s.capacity} · ${esc(s.host_name)}`,
    }
  })
  const mapCenter = zoneFocus
    ? zoneCenter(zoneFocus)
    : withCoords.length > 0
      ? { lat: withCoords[0].lat as number, lng: withCoords[0].lng as number }
      : gpsCenter || zoneCenter(profile.zone)
  // Marcador "Estás aquí": tu ubicación actual, si se conoce (al
  // abrir el mapa con permiso, o con el botón de rutas cercanas).
  // Así se ve en el mapa si estás lejos del inicio de una ruta.
  const youMarker: MapMarker[] = gpsCenter ? [
    { key: 'yo', lat: gpsCenter.lat, lng: gpsCenter.lng, emoji: '🧍', color: '#0A1B2E', popupHtml: '<b>Estás aquí</b>' },
  ] : []
  // El mapa abre en el deportivo (MapView: 'sport' por defecto, con
  // satélite de respaldo si falla); la elección se guarda.

  // Vista inmersiva del mapa: Sesiones → Mapa a pantalla completa
  // siempre (etapa 3), también sin sesiones con ubicación: el mapa
  // centrado en la zona elegida y la lista desplegable vacía con
  // «Crear sesión» se ven igual que con sesiones. Las rutas viven
  // en su propia pestaña.
  const showImmersiveMap = active && view === 'mapa'
  // Avisar a App (esconde el FAB "+" que el overlay taparía) y
  // bloquear el scroll de la página detrás mientras el mapa inmersivo
  // está abierto.
  useEffect(() => {
    onMapImmersiveChange?.(showImmersiveMap)
    // Al desmontar (cambiar de pestaña con el mapa abierto), avisar
    // que ya no está inmersivo para no dejar el FAB escondido.
    return () => { onMapImmersiveChange?.(false) }
  }, [showImmersiveMap, onMapImmersiveChange])
  useEffect(() => {
    if (!showImmersiveMap) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [showImmersiveMap])

  // Lista desplegable desde arriba sobre el mapa (maqueta final
  // Fase 1, patrón top sheet): vive ENCIMA del mapa sin desmontarlo;
  // cerrarla no pierde mapa, filtros, RSVP ni chat. «Me apunto» usa
  // la misma función join() de la lista; chat y detalle siguen en la
  // vista Lista («Ver en lista»).
  // Precarga de RSVP (compuerta tester ronda 1; etapa 3 ronda 1
  // la extendió a Lista): la lista desplegable, los pines, la hoja
  // inferior y las tarjetas de Lista muestran cupo y «ya estás
  // apuntado» reales, no «Cupo 0/4».
  // Reusa loadRsvps; cada sesión se pide una vez hasta que falle.
  const withCoordsKey = withCoords.map((s) => s.id).join(',')
  const sessionsKey = sessions.map((s) => s.id).join(',')
  useEffect(() => {
    // Corrección ronda 1 etapa 3: precargar también en Lista (todas
    // las sesiones, no solo las del mapa) para que el cupo, «ya
    // estás apuntado» y Cancelar se vean sin tocar nada; antes la
    // Lista nacía con cupo falso 0/4 y «Me apunto» aunque ya
    // estuviera apuntado. Mismo loadRsvps/rsvpRequested: cada
    // sesión se pide una vez hasta que falle (sin duplicar entre
    // Lista y Mapa).
    if (!active) return
    const ids = view === 'mapa' ? withCoordsKey : sessionsKey
    for (const id of ids.split(',').filter(Boolean)) {
      if (rsvps[id] === undefined && !rsvpRequested.current.has(id)) {
        rsvpRequested.current.add(id)
        void loadRsvps(id)
      }
    }
    // loadRsvps es estable en la práctica (solo usa setters);
    // rsvps entra para no re-pedir lo ya cargado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, view, withCoordsKey, sessionsKey, rsvps])

  // Abrir la lista de arriba colapsa la hoja inferior para que el
  // mapa no quede en franja; al cerrarla vuelve como estaba (si
  // Luis la movió a mano mientras tanto, se respeta su elección).
  const prevSheetState = useRef<SheetState>('medium')
  function toggleTopList(open: boolean) {
    if (open) {
      prevSheetState.current = sheetState
      setSheetState('collapsed')
    } else if (sheetState === 'collapsed') {
      setSheetState(prevSheetState.current)
    }
    setTopListOpen(open)
  }
  const topSheet = (
    <div className="pulso-top-sheet rounded-b-3xl bg-base-100/95 p-3 shadow-lg backdrop-blur">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-black leading-tight text-base-content">Sesiones en el mapa</p>
          <p className="text-xs pulso-text-soft">{withCoords.length} {withCoords.length === 1 ? 'sesión' : 'sesiones'} en el mapa</p>
        </div>
        <button
          type="button" aria-expanded={topListOpen}
          onClick={() => toggleTopList(!topListOpen)}
          className="pulso-press min-h-11 shrink-0 rounded-full border-2 border-primary px-3 text-sm font-black pulso-primary-text"
        >
          {topListOpen ? 'Cerrar lista' : 'Ver sesiones'}
        </button>
      </div>
      {msgInMap && msg && <p role="alert" className="alert alert-success mt-2 rounded-2xl text-sm shadow-md">{msg}</p>}
      {msgInMap && err && <p role="alert" className="alert alert-error mt-2 rounded-2xl text-sm shadow-md">{err}</p>}
      {topListOpen && (
        <div className="pulso-top-sheet-list mt-2 max-h-[45vh] space-y-2 overflow-y-auto">
          {withCoords.length === 0 && (
            <div className="rounded-2xl bg-base-200 p-3 text-center">
              <p className="font-bold text-base-content">Sin sesiones con ubicación aquí todavía.</p>
              <p className="pulso-text-soft text-sm">Crea la primera y saldrá en este mapa.</p>
              <PulsoBtn variant="coral" size="sm" className="mt-2 min-h-11 px-4" onClick={() => { if (guest) { onNeedAccount?.(); return } toggleTopList(false); setView('lista'); openDistance() }}>+ Crear sesión</PulsoBtn>
            </div>
          )}
          {withCoords.map((s) => {
            const list = rsvps[s.id]
            const mine = list?.find((r) => r.profile_id === profile.id)
            const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
            const isMine = s.host_id === profile.id
            return (
              <div key={s.id} className="rounded-2xl bg-base-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-black text-base-content">{sportEmoji(s.sport)} {s.title}</p>
                  <span className="shrink-0 rounded-full bg-base-100 px-2.5 py-1 text-xs font-black text-base-content">{list ? `${confirmed}/${s.capacity}` : '…'}</span>
                </div>
                <p className="text-sm font-semibold text-base-content">{weekdayName(s.date)} {formatDate(s.date)} · {s.time}</p>
                <p className="text-sm pulso-text-soft">📍 {s.place}</p>
                <p className="text-sm font-semibold pulso-text-soft">
                  {list ? `Cupo ${confirmed}/${s.capacity}` : rsvpLoading[s.id] ? 'Cargando cupo…' : rsvpError[s.id] ? 'Cupo sin cargar' : 'Cargando cupo…'} · {s.host_name}{s.notes ? ` · ${s.notes}` : ''}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {isMine && <span className="flex min-h-11 items-center text-sm font-bold pulso-text-soft">Es tu sesión</span>}
                  {!isMine && !list && !rsvpError[s.id] && (
                    <PulsoBtn variant="coral" size="sm" className="min-h-11 px-4" disabled>Cargando…</PulsoBtn>
                  )}
                  {!isMine && !list && rsvpError[s.id] && (
                    <PulsoBtn variant="ghost" size="sm" className="min-h-11 px-4" onClick={() => { rsvpRequested.current.add(s.id); void loadRsvps(s.id) }}>Reintentar cupo</PulsoBtn>
                  )}
                  {!isMine && list && !mine && (
                    <PulsoBtn variant="coral" size="sm" className="min-h-11 px-4" onClick={() => join(s, true)}>Me apunto</PulsoBtn>
                  )}
                  {mine && <span className="flex min-h-11 items-center text-sm font-bold pulso-text-soft">{mine.status === 'confirmed' ? 'Ya estás confirmado' : 'En lista de espera'}</span>}
                  <PulsoBtn variant="ghost" size="sm" className="min-h-11 px-4" onClick={() => { toggleTopList(false); setView('lista') }}>Ver en lista</PulsoBtn>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <div className="space-y-4">
      {/* Sin botón +Crear aquí: el único es el FAB flotante de
          App.tsx (pulido 1.0.19, en la captura de Luis se veían
          dos). En el mapa inmersivo la pastilla trae el suyo porque
          ahí el FAB se esconde. */}
      <h2 className="text-2xl font-black text-base-content">Sesiones y eventos</h2>

      {/* `alert` DaisyUI directo (mismo estilo que AlertBanner, sin
          su envoltorio de página: dentro de la pestaña doblaría el
          margen). */}
      {msg && <p role="alert" className="alert alert-success rounded-3xl text-sm shadow-md">{msg}</p>}
      {err && <p role="alert" className="alert alert-error rounded-3xl text-sm shadow-md">{err}</p>}

      {showForm && (
        <PulsoCard>
          <form onSubmit={create} className="space-y-3">
            <Field label="Título"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Ej. Pádel entre semana" /></Field>
            <div className="flex items-center justify-between gap-2 rounded-2xl bg-base-200 px-3 py-2">
              <p className="text-sm font-bold text-base-content">
                Distancia: {distanceKm !== null ? `${distanceKm} km` : 'sin distancia'}
              </p>
              <button type="button" onClick={openDistance} className="pulso-press min-h-11 rounded-full border-2 border-primary px-4 font-black pulso-primary-text">Cambiar</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Deporte">
                <select className={selectCls} value={sport} onChange={(e) => setSport(e.target.value)}>{SPORTS.map((s) => <option key={s}>{s}</option>)}</select>
              </Field>
              <Field label="Nivel">
                <select className={selectCls} value={level} onChange={(e) => setLevel(e.target.value as Level | 'todos')}>
                  <option value="todos">Todos los niveles</option>
                  {LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Fecha">
                <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
                {date && <p className="text-xs pulso-text-soft">Es {weekdayName(date)} — verifica que sea el día que quieres.</p>}
              </Field>
              <Field label="Hora"><input className={inputCls} type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></Field>
            </div>
            <Field label="Lugar / cancha"><input className={inputCls} value={place} onChange={(e) => setPlace(e.target.value)} required placeholder="Ej. Cancha Tajamar" /></Field>
            {/* Ubicación en el mapa: opcional. Si no se pone, la sesión
                solo sale en la lista. */}
            <div>
              <p className="mb-1 text-sm font-medium text-base-content">Ubicación en el mapa (opcional)</p>
              <div className="flex gap-2">
                <PulsoBtn type="button" variant="teal" className="flex-1" onClick={useMyLocation} disabled={locBusy}>
                  {locBusy ? 'Tomando ubicación…' : '📍 Usar mi ubicación'}
                </PulsoBtn>
                {lat !== null && lng !== null && (
                  <PulsoBtn type="button" variant="ghost" onClick={() => { setLat(null); setLng(null); setLocMsg('') }}>Quitar</PulsoBtn>
                )}
              </div>
              {locMsg && <p className="mt-1 text-xs font-semibold text-base-content">{locMsg}</p>}
              <p className="mt-1 text-xs pulso-text-soft">Si estás en el lugar de la sesión, guárdalo aquí y saldrá en el mapa.</p>
            </div>
            <Field label="Zona">
              <select className={selectCls} value={profile.zone} disabled>
                <option>{profile.zone}</option>
              </select>
            </Field>
            <Field label="Cupo (personas)"><input className={inputCls} type="number" min="2" max="50" value={capacity} onChange={(e) => setCapacity(e.target.value)} required /></Field>
            <PulsoBtn type="submit" variant="coral" className="w-full" disabled={saving}>{saving ? 'Creando…' : 'Crear sesión'}</PulsoBtn>
          </form>
        </PulsoCard>
      )}

      {/* Vista Lista / Mapa: Segmented único (spec §3.3.3; el
          tester de Fase 1 anotó que seguía con patrón manual). */}
      <Segmented
        value={view}
        onChange={(id) => { if (id === 'mapa') openMap(); else setView('lista') }}
        options={[
          { id: 'lista', label: '📋 Lista' },
          { id: 'mapa', label: `🗺️ Mapa (${withCoords.length})` },
        ]}
      />

      {/* Mapa inmersivo (Fase 1): contenedor fixed a pantalla completa.
          El mapa llena el área sobre la navegación + el dock de música
          (que quedan visibles y funcionales). La hoja es hija flex
          (modo dock): el mapa ocupa lo que queda arriba y la
          atribución de MapLibre queda visible justo encima de la hoja,
          nunca tapada. En escritorio la hoja es panel lateral. Se sale
          con ← Lista; + Crear sale del mapa y abre el formulario. */}
      {mapMounted && (
        <div
          className={`pulso-map-immersive ${gpsActive ? 'pulso-map-immersive-gps' : ''} ${showImmersiveMap ? '' : 'pulso-map-immersive-hidden'}`}
          aria-hidden={!showImmersiveMap}
          inert={!showImmersiveMap}
        >
          <div className="relative min-h-0 flex-1">
            <Suspense fallback={<div className="pulso-map-loading-bg flex h-full items-center justify-center text-sm font-bold text-base-content">🗺️ Cargando mapa…</div>}>
              <MapView
                center={mapCenter}
                zoom={15}
                markers={[...markers, ...youMarker, ...(showLive ? liveTrainersToMarkers(liveTrainers, profile.id) : [])]}
                offlineNote="📶 Sin internet: el mapa necesita internet para cargar las calles."
                immersive
              />
            </Suspense>
            {/* Pastilla flotante: salir a la lista + crear sesión.
                Segmented único (spec §3.3.3), como el cambio
                Lista/Mapa de arriba; + Crear es btn-primary. */}
            <div className="absolute left-2 z-20 flex items-center gap-2" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}>
              <div className="shadow-lg">
                <Segmented
                  value="mapa"
                  onChange={(id) => { if (id === 'lista') setView('lista') }}
                  options={[
                    { id: 'lista', label: '← Lista' },
                    { id: 'mapa', label: `🗺️ Mapa · ${profile.zone}` },
                  ]}
                />
              </div>
              <PulsoBtn variant="coral" size="sm" className="shadow-lg" onClick={() => { if (guest) { onNeedAccount?.(); return } setView('lista'); openDistance() }}>+ Crear</PulsoBtn>
            </div>
            {/* Lista desplegable desde arriba: el mapa sigue montado
                detrás. Baja a +140 px y deja libre la columna
                derecha (right 74 px) para no tapar los controles
                del mapa inmersivo (compuerta diseñador ronda 2):
                brújula +58..+116 y «Capas» +96..+140 quedan
                visibles y tocables, y la columna derecha (rumbo,
                Ubicación, zoom) tampoco queda debajo. */}
            <div className="absolute left-2 right-[74px] z-20" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 140px)' }}>
              {topSheet}
            </div>
          </div>
          <MapBottomSheet
            dock
            title="Sesiones en el mapa"
            count={withCoords.length}
            collapsedTitle={`Sesiones (${withCoords.length})`}
            state={sheetState}
            onStateChange={setSheetState}
            header={(
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowLive(!showLive)}
                    aria-pressed={showLive}
                    className={`pulso-press min-h-11 rounded-full px-4 text-sm font-bold shadow-sm ${showLive ? 'bg-primary text-primary-content' : 'border border-base-300 bg-base-100 pulso-text-soft'}`}
                  >
                    {showLive ? '🔴' : '⚪'} Entrenando ahora{liveTrainers.length > 0 ? ` (${liveTrainers.length})` : ''}
                  </button>
                  {showLive && liveTrainers.length === 0 && (
                    <span className="text-xs pulso-text-soft">Nadie entrena ahora mismo.</span>
                  )}
                </div>
              </div>
            )}
          >
            <div className="space-y-2">
              {withCoords.length === 0 && (
                <div className="rounded-2xl bg-base-200 p-4 text-center">
                  <p className="font-black text-base-content">Sin sesiones con ubicación todavía</p>
                  <p className="pulso-text-soft text-sm">Al crear una, toca «Usar mi ubicación» estando en el lugar y saldrá aquí.</p>
                </div>
              )}
              {withCoords.map((s) => {
                const list = rsvps[s.id]
                const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
                return (
                  <div key={s.id} className="rounded-2xl bg-base-200 p-3 shadow-sm">
                    <p className="font-black text-base-content">{sportEmoji(s.sport)} {s.title}</p>
                    <p className="text-sm font-semibold text-base-content">{weekdayName(s.date)} {formatDate(s.date)} · {s.time}</p>
                    <p className="text-sm pulso-text-soft">📍 {s.place}{s.notes ? ` · ${s.notes}` : ''}</p>
                    <p className="text-xs font-semibold pulso-text-soft">{list ? `Cupo ${confirmed}/${s.capacity}` : 'Cargando cupo…'} · {s.host_name}</p>
                  </div>
                )
              })}
              <p className="pt-1 text-center text-[11px] pulso-text-soft">Toca un marcador en el mapa para ver deporte, fecha, hora, lugar y cupos.</p>
            </div>
          </MapBottomSheet>
        </div>
      )}

      {view === 'lista' && (sessions.length === 0 ? (
        <PulsoCard>
          <div className="py-2 text-center">
            <p className="text-4xl" aria-hidden="true">🏅</p>
            <p className="mt-2 text-lg font-black text-base-content">No hay sesiones todavía</p>
            <p className="pulso-text-soft mx-auto mt-1 max-w-sm text-sm">Crea la primera en {profile.zone} e invita a tu grupo. Con ubicación, también saldrá en el mapa.</p>
            <PulsoBtn variant="coral" className="mt-3 min-h-12 px-6" onClick={() => { if (guest) { onNeedAccount?.(); return } openDistance() }}>+ Crear sesión</PulsoBtn>
          </div>
        </PulsoCard>
      ) : (
        <div className="space-y-2">
          {sessions.map((s) => {
            const list = rsvps[s.id]
            const mine = list?.find((r) => r.profile_id === profile.id)
            const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
            const isMine = s.host_id === profile.id
            return (
              <PulsoCard key={s.id}>
                <div className="flex gap-2"><Tag>{s.sport}</Tag><Tag>{s.level}</Tag><Tag>{s.zone}</Tag>{typeof s.lat === 'number' && <Tag>📍 En mapa</Tag>}</div>
                <div className="mt-2 flex items-start justify-between gap-2">
                  <p className="min-w-0 text-lg font-black text-base-content">{sportEmoji(s.sport)} {s.title}</p>
                  <span className="shrink-0 rounded-full bg-base-200 px-3 py-1 text-sm font-black text-base-content">{list ? `${confirmed}/${s.capacity}` : '…'}</span>
                </div>
                <p className="font-semibold text-base-content">{weekdayName(s.date)} {formatDate(s.date)} · {s.time}</p>
                <p className="text-sm pulso-text-soft">📍 {s.place} · {list ? `Cupo ${confirmed}/${s.capacity}` : rsvpError[s.id] ? 'Cupo sin cargar' : 'Cargando cupo…'} · Organiza {s.host_name}</p>
                {s.notes && <p className="mt-1 inline-block rounded-full bg-base-200 px-2.5 py-1 text-xs font-black text-base-content">{s.notes}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {list ? (
                    <PulsoBtn variant="ghost" size="sm" className="min-h-11" onClick={() => loadRsvps(s.id)}>
                      Ver quién va ({confirmed})
                    </PulsoBtn>
                  ) : rsvpError[s.id] ? (
                    <PulsoBtn variant="ghost" size="sm" className="min-h-11" onClick={() => { rsvpRequested.current.add(s.id); void loadRsvps(s.id) }}>
                      Reintentar cupo
                    </PulsoBtn>
                  ) : (
                    <PulsoBtn variant="ghost" size="sm" className="min-h-11" disabled>
                      Cargando cupo…
                    </PulsoBtn>
                  )}
                  <PulsoBtn variant="ghost" size="sm" onClick={async () => {
                    if (guest) { onNeedAccount?.(); return }
                    await loadRsvps(s.id)
                    setOpenChatId(openChatId === s.id ? null : s.id)
                  }}>
                    💬 Chat
                  </PulsoBtn>
                  {isMine && <span className="flex min-h-11 items-center text-sm font-bold pulso-text-soft">Es tu sesión</span>}
                  {!isMine && !list && !rsvpError[s.id] && (
                    <PulsoBtn variant="coral" size="sm" className="min-h-11 px-4" disabled>Cargando…</PulsoBtn>
                  )}
                  {!isMine && list && !mine && (
                    <PulsoBtn variant="coral" size="sm" className="min-h-11 px-4" onClick={() => join(s)}>Me apunto</PulsoBtn>
                  )}
                  {mine && confirmCancelId !== s.id && (
                    <span className="flex min-h-11 items-center text-sm font-bold pulso-text-soft">{mine.status === 'confirmed' ? 'Ya estás confirmado' : 'En lista de espera'}</span>
                  )}
                  {mine && confirmCancelId !== s.id && (
                    <PulsoBtn variant="ghost" size="sm" className="text-error" onClick={() => setConfirmCancelId(s.id)}>
                      Cancelar ({mine.status === 'confirmed' ? 'confirmado' : 'en espera'})
                    </PulsoBtn>
                  )}
                  {mine && confirmCancelId === s.id && (
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold">¿Seguro que cancelas tu lugar?</span>
                      <PulsoBtn variant="ghost" size="sm" className="font-bold text-error" onClick={async () => {
                        setErr('')
                        setConfirmCancelId(null)
                        try {
                          const res = await cancelRsvp(s.id, profile.id)
                          setMsg(res === 'queued' ? 'Se cancelará cuando vuelva internet.' : 'Cancelaste tu lugar en esta sesión.')
                          await loadRsvps(s.id)
                        } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo cancelar. Revisa tu internet e inténtalo de nuevo.') }
                      }}>
                        Sí, cancelar
                      </PulsoBtn>
                      <PulsoBtn variant="ghost" size="sm" onClick={() => setConfirmCancelId(null)}>No</PulsoBtn>
                    </span>
                  )}
                </div>
                {/* El chat ya NO se abre inline dentro de la tarjeta:
                    es una hoja inferior que SOLO se abre al tocar el
                    botón 💬 de una sesión, nunca al entrar a Sesiones.
                    La hoja se renderiza al final del componente. */}
              </PulsoCard>
            )
          })}
        </div>
      ))}
      {/* Hoja inferior de distancia (maqueta final Fase 1): primer
          paso de crear sesión. «Seguir» abre el formulario actual
          (hora, lugar y cupos con su validación y fecha local); si
          el formulario ya estaba abierto («Cambiar»), solo cierra.
          Cancelar no crea nada ni pierde el borrador. */}
      {showDistance && (
        <div className={`${gpsActive ? 'pulso-sheet-bottom-gps' : 'pulso-sheet-bottom'} fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl`} role="dialog" aria-modal="true" aria-label="Distancia de la sesión">
          <div className="absolute inset-0 bg-night/70" onClick={cancelDistance} />
          <div className="pulso-distance-sheet absolute inset-x-0 bottom-0 rounded-t-3xl bg-base-100 p-5 shadow-2xl">
            <p className="text-xs font-bold uppercase tracking-wider pulso-text-soft">Nueva sesión</p>
            <h3 className="mt-1 text-xl font-black text-base-content">¿Qué distancia tendrá?</h3>
            <div className="my-4 flex items-center justify-between">
              <button
                type="button" aria-label="Menos kilómetros" disabled={distanceKm === null || distanceKm <= 1}
                onClick={() => setDistanceKm((d) => (d === null ? d : Math.max(1, d - 1)))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40"
              >−</button>
              <p className="text-4xl font-black text-base-content" aria-live="polite">
                {distanceKm !== null ? `${distanceKm} km` : 'Sin distancia'}
              </p>
              <button
                type="button" aria-label="Más kilómetros" disabled={distanceKm === null || distanceKm >= 50}
                onClick={() => setDistanceKm((d) => (d === null ? d : Math.min(50, d + 1)))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40"
              >+</button>
            </div>
            <button
              type="button" aria-pressed={distanceKm === null}
              onClick={() => setDistanceKm(distanceKm === null ? 5 : null)}
              className={`pulso-press min-h-11 w-full rounded-full border-2 px-4 font-black ${distanceKm === null ? 'border-primary bg-primary text-primary-content' : 'border-base-300 pulso-text-soft'}`}
            >
              Sin distancia (pádel, yoga…)
            </button>
            <p className="mt-3 text-sm pulso-text-soft">Hora, punto de encuentro y cupos van en el siguiente paso, como hoy.</p>
            <PulsoBtn
              variant="coral" className="mt-3 min-h-12 w-full"
              onClick={() => {
                setShowDistance(false)
                // Fecha local de hoy si el borrador quedó de otro día
                // (no romper crear sesión de noche, 1.0.20/1.0.21).
                if (date < todayLocalISO()) setDate(todayLocalISO())
                setShowForm(true)
              }}
            >Seguir</PulsoBtn>
            <PulsoBtn variant="ghost" className="mt-2 min-h-11 w-full" onClick={cancelDistance}>Cancelar</PulsoBtn>
          </div>
        </div>
      )}
      {/* Hoja del chat de la sesión abierta (una a la vez). Fase 3:
          pasa a BottomSheet (MapBottomSheet, spec §3.3.4) con el
          mismo tirador que el mapa, como PublicProfile en Fase 2:
          flota encima del muelle de música (.pulso-sheet-bottom,
          z-40) y la navegación y la mini-barra quedan visibles.
          Tocar fuera o ✕ Cerrar la cierra; atrás la cierra antes
          de volver a la lista (slot close-session-chat, spec §3.4).
          El interior de SessionChat no se rediseña (spec §7). */}
      {(() => {
        const chatSession = sessions.find((s) => s.id === openChatId) ?? null
        if (!chatSession) return null
        const list = rsvps[chatSession.id]
        const isParticipant = chatSession.host_id === profile.id || list?.find((r) => r.profile_id === profile.id)?.status === 'confirmed'
        return (
          <div className={`${gpsActive ? 'pulso-sheet-bottom-gps' : 'pulso-sheet-bottom'} fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl`} role="dialog" aria-label={`Chat de ${chatSession.title}`}>
            {/* Fondo: cubre hasta encima del muelle de música; la
                navegación y la mini-barra quedan fuera y visibles.
                Tocar fuera cierra. */}
            <div className="absolute inset-0 bg-night/70" onClick={() => setOpenChatId(null)} />
            <MapBottomSheet
              title={`Chat · ${chatSession.title}`}
              count={0}
              collapsedTitle={`💬 Chat · ${chatSession.title}`}
              sheetClassName="bg-base-100"
              header={(
                <div className="flex items-center justify-between gap-2">
                  <h3 className="min-w-0 truncate text-lg font-bold text-base-content">💬 Chat · {chatSession.title}</h3>
                  <PulsoBtn variant="ghost" size="sm" onClick={() => setOpenChatId(null)}>✕ Cerrar</PulsoBtn>
                </div>
              )}
            >
              <div className="pb-1">
                <SessionChat
                  sessionId={chatSession.id}
                  profileId={profile.id}
                  profileName={profile.name}
                  isParticipant={isParticipant}
                  isAdmin={profile.is_admin === true}
                  active={active}
                />
              </div>
            </MapBottomSheet>
          </div>
        )
      })()}
      {view === 'lista' && (
        <div>
          <p className="pulso-text-soft text-xs font-bold uppercase tracking-wider">Ver zona en el mapa</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {zoneFocus && zoneFocus !== profile.zone && (
              <button
                type="button"
                onClick={() => { setZoneFocus(profile.zone); openMap() }}
                className="pulso-press min-h-11 rounded-full border-2 border-primary px-4 text-sm font-black pulso-primary-text"
              >← Mi zona ({profile.zone})</button>
            )}
            {ZONES.map((z) => (
              <button
                key={z} type="button" aria-pressed={zoneFocus === z}
                onClick={() => { setZoneFocus(z); openMap() }}
                className={`pulso-press min-h-11 rounded-full border-[1.5px] px-4 text-sm font-black ${zoneFocus === z ? 'border-primary bg-primary text-primary-content' : 'border-base-300 bg-base-200 text-base-content'}`}
              >{z}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
