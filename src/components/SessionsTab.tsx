import { lazy, Suspense, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Level, Profile, Rsvp, SessionItem } from '../lib/types'
import { LEVELS, SPORTS, ZONES } from '../lib/types'
import { cancelRsvp, createSession, joinSession, listRsvps } from '../lib/store'
import { subscribeLiveTrainers, type LiveTrainer } from '../lib/liveTraining'
import SessionChat from './SessionChat'
import LiveTrainingLayer, { liveTrainersToMarkers } from './LiveTrainingLayer'
import { formatDate, todayISO, weekdayName } from '../lib/utils'
import { PulsoBtn, PulsoCard, Empty, Field, inputCls, selectCls, Tag, Segmented } from './ui'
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

export default function SessionsTab({ profile, sessions, onRefresh, createSignal = 0, guest = false, onNeedAccount, gpsActive = false, onMapImmersiveChange, backButtonRef }: { profile: Profile; sessions: SessionItem[]; onRefresh: () => void; createSignal?: number; guest?: boolean; onNeedAccount?: () => void; gpsActive?: boolean; onMapImmersiveChange?: (active: boolean) => void; backButtonRef?: MutableRefObject<SessionsBackHandle | null> }) {
  const [showForm, setShowForm] = useState(false)
  // Creando la sesión (doble toque): el botón se deshabilita
  // mientras createSession está en vuelo.
  const [saving, setSaving] = useState(false)
  // El botón flotante "+" (App.tsx) abre el formulario de crear: cada
  // toque suma 1 a createSignal y aquí se abre el formulario.
  // En modo invitado el botón no existe, pero si llegara la señal se
  // ignora: crear sesión necesita cuenta.
  const createSignalRef = useRef(0)
  useEffect(() => {
    if (createSignal > createSignalRef.current) { createSignalRef.current = createSignal; if (!guest) setShowForm(true) }
  }, [createSignal, guest])
  const [title, setTitle] = useState('')
  const [sport, setSport] = useState('Pádel')
  const [level, setLevel] = useState<Level | 'todos'>('todos')
  const [date, setDate] = useState(todayISO())
  const [time, setTime] = useState('19:00')
  const [place, setPlace] = useState('')
  const [capacity, setCapacity] = useState('4')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [rsvps, setRsvps] = useState<Record<string, Rsvp[]>>({})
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
      closeMap: () => setView('lista'),
      hasChat: openChatId !== null,
      closeChat: () => setOpenChatId(null),
    }
    return () => { backButtonRef.current = null }
  }, [backButtonRef, openChatId])
  // Estado de la hoja inferior inmersiva (contraída / media /
  // expandida). Empieza en media, como antes.
  const [sheetState, setSheetState] = useState<SheetState>('medium')
  // Suscripción al mapa en vivo: solo en vista mapa.
  useEffect(() => {
    if (view !== 'mapa') return
    return subscribeLiveTrainers(setLiveTrainers)
  }, [view])
  // Centro del mapa: GPS del usuario si ya dio permiso, si no su zona
  // (Isla Mujeres si es su zona), nunca siempre Cancún centro.
  const [gpsCenter, setGpsCenter] = useState<{ lat: number; lng: number } | null>(null)

  // Al abrir el mapa, intenta centrar en el GPS si el permiso ya está
  // concedido (sin preguntar de nuevo); si no, centra en su zona.
  function openMap() {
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
    const list = await listRsvps(id)
    setRsvps((prev) => ({ ...prev, [id]: list }))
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
        ...(lat !== null && lng !== null ? { lat, lng } : {}),
      })
      setMsg(`Sesión creada para ${weekdayName(date)} ${formatDate(date)}. ¡Compártela con tus compañeros!`)
      setTitle(''); setPlace(''); setLat(null); setLng(null); setLocMsg(''); setShowForm(false)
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
      popupHtml: `<b>${esc(s.title)}</b><br>${esc(s.sport)} · ${esc(s.level)}<br>${esc(weekdayName(s.date))} ${esc(formatDate(s.date))} · ${esc(s.time)}<br>${esc(s.place)}<br>Cupo ${confirmed}/${s.capacity} · ${esc(s.host_name)}`,
    }
  })
  const mapCenter = withCoords.length > 0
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

  // Vista inmersiva del mapa (Fase 1): Sesiones → Mapa a pantalla
  // completa cuando hay sesiones con ubicación que mostrar. Sin
  // sesiones con ubicación, la vista de mapa sigue siendo la de antes
  // (mensaje vacío), sin overlay. La lista no cambia: solo cambia
  // dónde se dibuja el mapa. Las rutas viven en su propia pestaña.
  const showImmersiveMap = view === 'mapa' && withCoords.length > 0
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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-black text-base-content">Sesiones y eventos</h2>
        <PulsoBtn variant="coral" onClick={() => { if (guest) { onNeedAccount?.(); return } setShowForm(!showForm) }}>+ Crear</PulsoBtn>
      </div>

      {/* `alert` DaisyUI directo (mismo estilo que AlertBanner, sin
          su envoltorio de página: dentro de la pestaña doblaría el
          margen). */}
      {msg && <p role="alert" className="alert alert-success rounded-3xl text-sm shadow-md">{msg}</p>}
      {err && <p role="alert" className="alert alert-error rounded-3xl text-sm shadow-md">{err}</p>}

      {showForm && (
        <PulsoCard>
          <form onSubmit={create} className="space-y-3">
            <Field label="Título"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Ej. Pádel entre semana" /></Field>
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
                {date && <p className="text-xs text-base-content/60">Es {weekdayName(date)} — verifica que sea el día que quieres.</p>}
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
              <p className="mt-1 text-xs text-base-content/60">Si estás en el lugar de la sesión, guárdalo aquí y saldrá en el mapa.</p>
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

      {view === 'mapa' && !showImmersiveMap && (
        <div className="space-y-3">
          {withCoords.length === 0 ? (
            <Empty text="Ninguna sesión tiene ubicación en el mapa todavía. Al crear una, toca «Usar mi ubicación» estando en el lugar." />
          ) : (
            <>
              <LiveTrainingLayer trainers={liveTrainers} visible={showLive} onToggle={setShowLive} selfProfileId={profile.id} />
              <Suspense fallback={<div className="rounded-2xl bg-night p-4 text-center text-sm text-white/70" style={{ height: 320 }}>Cargando mapa…</div>}>
                <div className="relative" style={{ height: 320 }}>
                  <MapView center={mapCenter} markers={[...markers, ...youMarker, ...(showLive ? liveTrainersToMarkers(liveTrainers, profile.id) : [])]} height={320} offlineNote="📶 Sin internet: el mapa necesita internet para cargar las calles." />
                  <MapBottomSheet title="Sesiones en el mapa" count={withCoords.length}>
                    <div className="space-y-2">
                      {withCoords.map((s) => {
                        const list = rsvps[s.id]
                        const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
                        return (
                          <div key={s.id} className="rounded-xl bg-base-200 p-2 shadow-sm">
                            <p className="text-sm font-bold text-base-content">{sportEmoji(s.sport)} {s.title}</p>
                            <p className="text-xs text-base-content/60">{weekdayName(s.date)} {formatDate(s.date)} · {s.time} · {s.place}</p>
                            <p className="text-xs font-semibold text-base-content/70">Cupo {confirmed}/{s.capacity} · {s.host_name}</p>
                          </div>
                        )
                      })}
                      <p className="pt-1 text-center text-[11px] text-base-content/60">Toca un marcador en el mapa para ver deporte, fecha, hora, lugar y cupos.</p>
                    </div>
                  </MapBottomSheet>
                </div>
              </Suspense>
              <p className="text-center text-xs text-base-content/60">Toca un marcador para ver deporte, fecha, hora, lugar y cupos. Las sesiones sin ubicación solo salen en la lista. Las rutas para entrenar están en la pestaña Rutas.</p>
            </>
          )}
        </div>
      )}

      {/* Mapa inmersivo (Fase 1): contenedor fixed a pantalla completa.
          El mapa llena el área sobre la navegación + el dock de música
          (que quedan visibles y funcionales). La hoja es hija flex
          (modo dock): el mapa ocupa lo que queda arriba y la
          atribución de MapLibre queda visible justo encima de la hoja,
          nunca tapada. En escritorio la hoja es panel lateral. Se sale
          con ← Lista; + Crear sale del mapa y abre el formulario. */}
      {showImmersiveMap && (
        <div className={`pulso-map-immersive ${gpsActive ? 'pulso-map-immersive-gps' : ''}`}>
          <div className="relative min-h-0 flex-1">
            <Suspense fallback={<div className="flex h-full items-center justify-center bg-[#EFEAE2] text-sm font-bold text-night">🗺️ Cargando mapa…</div>}>
              <MapView
                center={mapCenter}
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
              {!guest && (
                <PulsoBtn variant="coral" size="sm" className="shadow-lg" onClick={() => { setView('lista'); setShowForm(true) }}>+ Crear</PulsoBtn>
              )}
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
                    className={`pulso-press rounded-full px-3 py-1.5 text-xs font-bold shadow-sm ${showLive ? 'bg-pulso text-night' : 'border border-base-300 bg-base-100 text-base-content/70'}`}
                  >
                    {showLive ? '🔴' : '⚪'} Entrenando ahora{liveTrainers.length > 0 ? ` (${liveTrainers.length})` : ''}
                  </button>
                  {showLive && liveTrainers.length === 0 && (
                    <span className="text-xs text-base-content/60">Nadie entrena ahora mismo.</span>
                  )}
                </div>
              </div>
            )}
          >
            <div className="space-y-2">
              {withCoords.map((s) => {
                const list = rsvps[s.id]
                const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
                return (
                  <div key={s.id} className="rounded-xl bg-base-200 p-2 shadow-sm">
                    <p className="text-sm font-bold text-base-content">{sportEmoji(s.sport)} {s.title}</p>
                    <p className="text-xs text-base-content/60">{weekdayName(s.date)} {formatDate(s.date)} · {s.time} · {s.place}</p>
                    <p className="text-xs font-semibold text-base-content/70">Cupo {confirmed}/{s.capacity} · {s.host_name}</p>
                  </div>
                )
              })}
              <p className="pt-1 text-center text-[11px] text-base-content/60">Toca un marcador en el mapa para ver deporte, fecha, hora, lugar y cupos.</p>
            </div>
          </MapBottomSheet>
        </div>
      )}

      {view === 'lista' && (sessions.length === 0 ? <Empty text="No hay sesiones todavía. Crea la primera e invita a tu grupo." /> : (
        <div className="space-y-2">
          {sessions.map((s) => {
            const list = rsvps[s.id]
            const mine = list?.find((r) => r.profile_id === profile.id)
            const confirmed = list?.filter((r) => r.status === 'confirmed').length ?? 0
            return (
              <PulsoCard key={s.id}>
                <div className="flex gap-2"><Tag>{s.sport}</Tag><Tag>{s.level}</Tag><Tag>{s.zone}</Tag>{typeof s.lat === 'number' && <Tag>📍 En mapa</Tag>}</div>
                <p className="mt-2 text-lg font-bold">{s.title}</p>
                <p className="text-sm text-base-content/70">{weekdayName(s.date)} {formatDate(s.date)} · {s.time} · {s.place} · Organiza {s.host_name} · Cupo {confirmed}/{s.capacity}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <PulsoBtn variant="ghost" size="sm" onClick={() => loadRsvps(s.id)}>
                    Ver quién va ({confirmed})
                  </PulsoBtn>
                  <PulsoBtn variant="ghost" size="sm" onClick={async () => {
                    if (guest) { onNeedAccount?.(); return }
                    await loadRsvps(s.id)
                    setOpenChatId(openChatId === s.id ? null : s.id)
                  }}>
                    💬 Chat
                  </PulsoBtn>
                  {!mine && (
                    <PulsoBtn variant="coral" size="sm" className="px-3 py-1.5" onClick={async () => {
                      if (guest) { onNeedAccount?.(); return }
                      setErr('')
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
                    }}>Me apunto</PulsoBtn>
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
                  sessionTitle={chatSession.title}
                  profileId={profile.id}
                  profileName={profile.name}
                  isParticipant={isParticipant}
                  isAdmin={profile.is_admin === true}
                  onClose={() => setOpenChatId(null)}
                />
              </div>
            </MapBottomSheet>
          </div>
        )
      })()}
      <p className="text-center text-xs text-base-content/60">Zonas disponibles: {ZONES.join(' · ')}</p>
    </div>
  )
}
