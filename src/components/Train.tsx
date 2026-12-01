import { useEffect, useState, type MutableRefObject } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { SPORTS } from '../lib/types'
import { createPost, deleteWorkout, logWorkout } from '../lib/store'
import { buildRoutePostText, findRoutePost, parseRoutePost } from '../lib/routeShare'
import { formatDate, paceMinKm, todayISO } from '../lib/utils'
import GpsTracker from './GpsTracker'
import type { GpsProgress } from './GpsTracker'
import type { RecommendedRoute } from '../lib/routes'
import type { MusicStatus } from './MusicPlayer'
import type { SheetState } from './MapBottomSheet'
import CoachPlan from './CoachPlan'
import ImportWorkout from './ImportWorkout'
import ImportWatch from './ImportWatch'
import PublishWorkoutCard from './PublishWorkoutCard'
import type { PublishVisibility } from './PublishWorkoutCard'
import WorkoutPostCard from './WorkoutPostCard'
import { Empty, SectionTitle, inputCls, selectCls } from './ui'

export interface TrainActivity { gps: GpsProgress | null; music: MusicStatus | null }

/** Lo que Train expone a App para el botón atrás (T3.1): si hay
 *  sub-vista abierta y cómo cerrarla sin remontar. App lo lee en
 *  cada pulsación desde este ref. */
export interface TrainBackHandle {
  /** Detalle de un entrenamiento o tarjeta de publicar abiertos. */
  hasSubview: boolean
  /** Cierra detalle y publicar; Luis se queda en Entrenar. */
  closeSubview: () => void
}

/** Entrenar (T2): mapa a pantalla completa como protagonista, con
 *  hoja inferior de 3 estados. El mapa y los controles de GPS viven
 *  en GpsTracker; Train pone el tema claro/oscuro, el estado de la
 *  hoja y, dentro de la hoja, todas las secciones que ya tenía:
 *  publicar, resumen, plan del coach, registro manual, historial e
 *  importación. Nada se elimina. El mini reproductor NO se copia
 *  aquí: sigue en el dock de App.tsx, como siempre. */
export default function Train({ profile, workouts, posts, onRefresh, onActivity, guideRoute, onGuideDone, backButtonRef, onSavedGoHome }: { profile: Profile; workouts: Workout[]; posts: Post[]; onRefresh: () => void; onActivity?: (a: TrainActivity) => void; guideRoute?: RecommendedRoute | null; onGuideDone?: () => void; backButtonRef?: MutableRefObject<TrainBackHandle | null>; /** A4: al confirmar/cerrar la tarjeta de publicar tras guardar, ir a Inicio (App lo cablea a goTab('inicio')). */ onSavedGoHome?: () => void }) {
  // Tema claro / oscuro SOLO en Entrenar (decisión aprobada): se
  // guarda en localStorage y se aplica con data-theme en la raíz de
  // esta pantalla; los temas "pulso" / "pulso-dark" viven en
  // src/index.css (copiados de la maqueta). Sin valor guardado,
  // se sigue el sistema.
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('pulso_entrenar_theme')
      if (saved) return saved === 'dark'
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
    } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('pulso_entrenar_theme', dark ? 'dark' : 'light') } catch { /* noop */ }
  }, [dark])

  // Hoja inferior: contraída (~76 px) / media (42%) / expandida
  // (85%). Empieza en media para que se vean los controles de
  // grabación. Al guardar un GPS se expande sola para mostrar la
  // tarjeta de publicar; "Recorrer esta ruta" la deja en media.
  const [sheet, setSheet] = useState<SheetState>('medium')
  useEffect(() => {
    if (guideRoute) setSheet('medium')
  }, [guideRoute])
  const [gps, setGps] = useState<GpsProgress | null>(null)

  // La música ya no vive aquí: el reproductor está montado en App.tsx
  // y se ve abajo en esta misma pantalla (o como mini-barra en las
  // demás pestañas), así que al cambiar de pestaña no se corta.
  useEffect(() => {
    onActivity?.({ gps, music: null })
  }, [gps, onActivity])
  const [sport, setSport] = useState('Caminata')
  const [date, setDate] = useState(todayISO())
  const [duration, setDuration] = useState('30')
  const [distance, setDistance] = useState('')
  const [notes, setNotes] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  // Guardando el registro manual (doble toque): el botón se
  // deshabilita mientras logWorkout está en vuelo.
  const [saving, setSaving] = useState(false)
  // Detalle abierto del historial (id del entrenamiento) y tarjeta de
  // publicar (el entrenamiento recién guardado con GPS o uno del
  // historial que aún no se publicó).
  const [openDetail, setOpenDetail] = useState<string | null>(null)
  const [toPublish, setToPublish] = useState<Workout | null>(null)
  // Botón atrás (T3.1): avisar a App si hay sub-vista abierta y
  // exponer cómo cerrarla sin remontar (cerrar detalle/publicar no
  // toca el borrador del registro manual ni la hoja).
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: openDetail !== null || toPublish !== null,
      closeSubview: () => { setOpenDetail(null); setToPublish(null) },
    }
    return () => { backButtonRef.current = null }
  }, [openDetail, toPublish, backButtonRef])
  useEffect(() => {
    if (toPublish) setSheet('expanded')
  }, [toPublish])

  const totalKm = workouts.reduce((s, w) => s + (w.distance_km || 0), 0)
  const totalMin = workouts.reduce((s, w) => s + w.duration_min, 0)

  async function saveManual(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setErr(''); setMsg(''); setSaving(true)
    try {
      await logWorkout({
        profile_id: profile.id, sport, date,
        duration_min: Number(duration) || 0,
        distance_km: distance ? Number(distance) : undefined,
        notes: notes.trim() || undefined,
      })
      setMsg('Entrenamiento guardado.')
      setNotes(''); setDistance('')
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo guardar.') }
    finally { setSaving(false) }
  }

  // Interruptor de tema (Fase 1, spec §4.2): vive en el encabezado
  // de la hoja inferior (GpsTracker lo recibe como headerActions y
  // lo dibuja en el `header` de la hoja), no en la pastilla flotante
  // del mapa, donde estaba escondido. Compacto: una sola fila con el
  // toggle y las dos etiquetas. Sigue actuando SOLO sobre el
  // contenedor de esta pantalla (data-theme de abajo), nunca sobre
  // la raíz de la app (guarda anti-fuga, spec §6).
  const themeToggle = (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-base-200 px-2 py-1 text-base-content select-none">
      <span className="text-[11px] font-bold">Claro</span>
      <input
        type="checkbox"
        className="toggle toggle-primary toggle-sm"
        checked={dark}
        onChange={(e) => setDark(e.target.checked)}
        aria-label="Cambiar a tema oscuro"
      />
      <span className="text-[11px] font-bold">Oscuro</span>
    </label>
  )

  return (
    <div data-theme={dark ? 'pulso-dark' : 'pulso'}>
      <GpsTracker
        profile={profile}
        onProgress={setGps}
        // "Ver registro manual" en la hoja: no esconde el mapa, solo
        // expande la hoja para que el formulario quede a la vista.
        onCancel={() => setSheet('expanded')}
        guide={guideRoute}
        onClearGuide={() => onGuideDone?.()}
        sheetState={sheet}
        onSheetStateChange={setSheet}
        headerActions={themeToggle}
        onSave={async (r) => {
          const saved = await logWorkout({ profile_id: profile.id, sport: r.sport, date: todayISO(), duration_min: r.durationMin, distance_km: r.distanceKm, steps: r.steps, notes: `Ruta GPS · ${r.route.length} puntos`, route: r.route })
          setToPublish(saved)
          onGuideDone?.()
          onRefresh()
        }}
      >
        {/* Tarjeta de publicar: al guardar un GPS (o desde el
            historial), aparece arriba de la hoja, expandida. */}
        {toPublish && (
          <PublishWorkoutCard
            workout={toPublish}
            onPublish={async (note, visibility: PublishVisibility) => {
              setErr('')
              try {
                if (visibility === 'comunidad') {
                  await createPost(profile.id, profile.name, buildRoutePostText(toPublish, note))
                  setMsg('Recorrido publicado en Comunidad.')
                } else {
                  setMsg('Recorrido guardado solo para ti.')
                }
              } catch (e2) {
                setErr(e2 instanceof Error ? e2.message : 'No se pudo publicar.')
                return
              }
              setToPublish(null)
              onRefresh()
              // A4: tras publicar (o cerrar la tarjeta), ir a Inicio
              // para que la actividad nueva se vea en el feed y el
              // contador de entrenamientos suba.
              onSavedGoHome?.()
            }}
            onClose={() => { setToPublish(null); onRefresh(); onSavedGoHome?.() }}
          />
        )}

        {/* Resumen (antes arriba de la pantalla, ahora en la hoja).
            Fase 1: tamaños normalizados a la escala tipográfica
            (spec §3.2): etiquetas text-[11px], valores text-2xl. */}
        <div className="stats stats-horizontal w-full bg-base-200 shadow-xs">
          <div className="stat px-3 py-3 place-items-center text-center">
            <div className="stat-title text-[11px] font-bold uppercase tracking-wider">Entrenamientos</div>
            <div className="stat-value text-2xl font-extrabold tabular-nums">{workouts.length}</div>
          </div>
          <div className="stat px-3 py-3 place-items-center text-center">
            <div className="stat-title text-[11px] font-bold uppercase tracking-wider">Distancia total</div>
            <div className="stat-value text-2xl font-extrabold tabular-nums">{totalKm.toFixed(1)}</div>
            <div className="stat-desc">km</div>
          </div>
          <div className="stat px-3 py-3 place-items-center text-center">
            <div className="stat-title text-[11px] font-bold uppercase tracking-wider">Tiempo total</div>
            <div className="stat-value text-2xl font-extrabold tabular-nums">{totalMin}</div>
            <div className="stat-desc">min</div>
          </div>
        </div>

        <CoachPlan profile={profile} workouts={workouts} onRefresh={onRefresh} />

        <div className="rounded-box bg-base-200 p-4 shadow-xs">
          <SectionTitle className="mb-3">Registro manual</SectionTitle>
          <form onSubmit={saveManual} className="space-y-3">
            <label className="block text-sm font-semibold text-base-content">
              <span className="mb-1 block">Deporte</span>
              <select className={selectCls} value={sport} onChange={(e) => setSport(e.target.value)}>
                {SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm font-semibold text-base-content">
                <span className="mb-1 block">Fecha</span>
                <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
              </label>
              <label className="block text-sm font-semibold text-base-content">
                <span className="mb-1 block">Duración (min)</span>
                <input className={inputCls} type="number" min="1" value={duration} onChange={(e) => setDuration(e.target.value)} required />
              </label>
            </div>
            <label className="block text-sm font-semibold text-base-content">
              <span className="mb-1 block">Distancia (km, opcional)</span>
              <input className={inputCls} type="number" step="0.1" min="0" value={distance} onChange={(e) => setDistance(e.target.value)} placeholder="Ej. 5" />
            </label>
            <label className="block text-sm font-semibold text-base-content">
              <span className="mb-1 block">Notas (opcional)</span>
              <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Cómo te sentiste…" />
            </label>
            {err && <p className="alert alert-error py-2 text-sm">{err}</p>}
            {msg && <p className="alert alert-success py-2 text-sm">{msg}</p>}
            <button type="submit" className="btn btn-primary w-full" disabled={saving}>{saving ? 'Guardando…' : 'Guardar entrenamiento'}</button>
          </form>
        </div>

        <SectionTitle>Tu historial</SectionTitle>
        {workouts.length === 0 ? <Empty text="Aún no hay entrenamientos. Graba tu primera caminata con GPS o regístrala manual." /> : (
          <div className="space-y-2">
            {workouts.map((w) => {
              const published = findRoutePost(posts, w.id)
              const publishedNote = published ? parseRoutePost(published.text)?.note : undefined
              // La nota automática del GPS («Ruta GPS · N puntos») no se
              // muestra: no dice nada y el mapa ya está en el detalle.
              const userNotes = w.notes && !w.notes.startsWith('Ruta GPS · ') ? w.notes : undefined
              return (
                <div key={w.id} className="rounded-box bg-base-200 p-3 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" className="flex-1 text-left" onClick={() => setOpenDetail(openDetail === w.id ? null : w.id)} title="Ver detalle">
                      <p className="font-bold text-base-content">{w.sport} · {formatDate(w.date)}</p>
                      <p className="text-sm text-base-content/70">{w.duration_min} min{w.distance_km ? ` · ${w.distance_km} km · ${paceMinKm(w.distance_km, w.duration_min)}` : ''}{w.steps ? ` · 👣 ${w.steps.toLocaleString('es-MX')} pasos` : ''}</p>
                      <p className="text-xs font-semibold text-primary">{openDetail === w.id ? 'Ocultar detalle' : 'Ver detalle'}</p>
                    </button>
                    <button type="button" className="shrink-0 text-sm text-error underline" onClick={async () => { await deleteWorkout(w.id); onRefresh() }}>Borrar</button>
                  </div>
                  {openDetail === w.id && (
                    <div className="mt-2 space-y-2">
                      <WorkoutPostCard sport={w.sport} distanceKm={w.distance_km} durationMin={w.duration_min} steps={w.steps} route={w.route} />
                      {userNotes && <p className="text-sm text-base-content/70">{userNotes}</p>}
                      {published ? (
                        <p className="alert alert-success py-2 text-sm font-semibold">
                          Publicado en Comunidad{publishedNote ? ` · «${publishedNote}»` : ''}
                        </p>
                      ) : (
                        <button type="button" className="btn btn-primary w-full" onClick={() => setToPublish(w)}>Publicar recorrido</button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Importar entrenamientos (GPX/TCX o del reloj): colapsado al
            final, después del historial — es de uso ocasional y antes
            tapaba lo principal de Entrenar. */}
        <details className="rounded-box bg-base-200 p-4 shadow-xs">
          <summary className="cursor-pointer font-bold text-base-content">⋯ Más opciones: importar entrenamientos</summary>
          <div className="mt-3 space-y-4">
            {/* Importar desde Strava / Garmin / Google Fit: el archivo se lee
                en el teléfono, se muestra una vista previa y se guarda como
                un entrenamiento normal (rachas, medallas y retos). */}
            <ImportWorkout profile={profile} workouts={workouts} onRefresh={onRefresh} />
            {/* Entrenamientos grabados en el reloj (Samsung Watch, Garmin...)
                vía Health Connect: solo sale en la app nativa. */}
            <ImportWatch profile={profile} workouts={workouts} onRefresh={onRefresh} />
          </div>
        </details>
      </GpsTracker>
    </div>
  )
}
