// Secciones de entrenamiento (Entrenador IA, registro manual,
// historial e importar): extraídas de Train.tsx sin reescribir
// lógica (decisión dashboard #2, spec
// docs/spec-entrenar-limpio-brujula.md). Viven en Perfil ›
// Entrenamiento; Entrenar queda solo con mapa + grabar. La tarjeta
// de publicar tras guardar GPS se queda en Train (R1 de la spec:
// duplicación pequeña y deliberada, no unificar en este lote).
//
// B1 (diseñador): el grupo es el de la maqueta — etiqueta
// ENTRENAMIENTO + insignia «Nuevo lugar» y 3 FILAS (Entrenador IA,
// Registro manual, Historial con contador real) que abren
// SUBPANELES A PANTALLA COMPLETA con los mismos componentes
// (CoachPlan, formulario manual, historial, importar) dentro.
// Nada de TrainingSections volcado en línea en el scroll de Perfil.
import { useEffect, useState, type MutableRefObject, type ReactNode } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { SPORTS } from '../lib/types'
import { createPost, deleteWorkout, getPlan, logWorkout } from '../lib/store'
import { goalLabel } from '../lib/coach'
import { buildRoutePostText, findRoutePost, parseRoutePost } from '../lib/routeShare'
import { formatDate, paceMinKm, todayISO } from '../lib/utils'
import CoachPlan from './CoachPlan'
import ImportWorkout from './ImportWorkout'
import ImportWatch from './ImportWatch'
import PublishWorkoutCard from './PublishWorkoutCard'
import type { PublishVisibility } from './PublishWorkoutCard'
import WorkoutPostCard from './WorkoutPostCard'
import { Empty, PulsoCard, SectionTitle, inputCls, selectCls } from './ui'

type TrainingPanel = 'coach' | 'manual' | 'history' | null

/** Subpanel a pantalla completa (mismo patrón que Sensores y Crear
 *  ruta: fixed z-50, título + ✕, contenido con scroll). */
function TrainingSubpanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-base-100">
      <div className="mx-auto max-w-lg space-y-4 p-4 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-2xl font-black text-base-content">{title}</h2>
          <button type="button" onClick={onClose} aria-label={`Cerrar ${title}`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-base-200 text-lg font-black text-base-content">✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function TrainingRow({ icon, title, subtitle, onClick }: { icon: string; title: string; subtitle: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="pulso-press flex min-h-11 w-full items-center gap-3 py-3 text-left">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-base-200 text-xl" aria-hidden="true">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-bold text-base-content">{title}</span>
          <span className="block truncate text-sm pulso-text-soft">{subtitle}</span>
        </span>
        <span className="shrink-0 pulso-text-soft" aria-hidden="true">›</span>
      </button>
    </li>
  )
}

export default function TrainingSections({ profile, workouts, posts, onRefresh, onSavedGoHome, subpanelRef, onSubpanelChange }: {
  profile: Profile
  workouts: Workout[]
  posts: Post[]
  onRefresh: () => void
  /** A4 (igual que en Train): al confirmar/cerrar la tarjeta de publicar, ir a Inicio. */
  onSavedGoHome?: () => void
  /** Botón atrás (patrón ref de Search): ProfileTab cierra el
   *  subpanel abierto con esto. */
  subpanelRef?: MutableRefObject<{ close: () => void } | null>
  /** Avisa a ProfileTab si hay un subpanel abierto (para el botón atrás). */
  onSubpanelChange?: (open: boolean) => void
}) {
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
  // publicar (un entrenamiento del historial que aún no se publicó).
  const [openDetail, setOpenDetail] = useState<string | null>(null)
  const [toPublish, setToPublish] = useState<Workout | null>(null)
  // Subpanel abierto a pantalla completa (B1): null = solo las filas.
  const [panel, setPanel] = useState<TrainingPanel>(null)
  // Resumen real del plan para la fila del Entrenador IA (el plan lo
  // carga CoachPlan; aquí solo se lee su resumen para el subtítulo).
  const [planSummary, setPlanSummary] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    getPlan(profile.id)
      .then((p) => {
        if (!alive) return
        setPlanSummary(p
          ? `Plan ${p.sport} · ${goalLabel(p.goal)}${p.week_goal_km ? ` · ~${p.week_goal_km} km/sem` : ''}`
          : null)
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [profile.id])

  // Botón atrás: exponer cómo cerrar el subpanel sin desmontar
  // Perfil, y avisar a ProfileTab cuando hay uno abierto.
  useEffect(() => {
    if (subpanelRef) subpanelRef.current = { close: () => setPanel(null) }
    onSubpanelChange?.(panel !== null)
    return () => { if (subpanelRef) subpanelRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, subpanelRef])

  function openPanel(p: TrainingPanel) {
    setErr(''); setMsg('')
    setPanel(p)
  }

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

  const historyCount = workouts.length

  return (
    <>
      <PulsoCard>
        <div className="mb-1 flex items-center gap-2">
          <p className="text-xs font-black uppercase tracking-wider pulso-text-soft">Entrenamiento</p>
          <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-black text-primary-content">Nuevo lugar</span>
        </div>
        <ul className="divide-y divide-base-300">
          <TrainingRow
            icon="🤖"
            title="Entrenador IA"
            subtitle={planSummary ?? 'Arma tu plan semanal'}
            onClick={() => openPanel('coach')}
          />
          <TrainingRow
            icon="✏️"
            title="Registro manual"
            subtitle="Guarda un entrenamiento sin GPS"
            onClick={() => openPanel('manual')}
          />
          <TrainingRow
            icon="📋"
            title="Historial"
            subtitle={historyCount === 1 ? '1 entrenamiento' : `${historyCount} entrenamientos`}
            onClick={() => openPanel('history')}
          />
        </ul>
      </PulsoCard>

      {panel === 'coach' && (
        <TrainingSubpanel title="Entrenador IA" onClose={() => setPanel(null)}>
          <CoachPlan profile={profile} workouts={workouts} onRefresh={onRefresh} />
        </TrainingSubpanel>
      )}

      {panel === 'manual' && (
        <TrainingSubpanel title="Registro manual" onClose={() => setPanel(null)}>
          <div className="rounded-box bg-base-200 p-4 shadow-xs">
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
        </TrainingSubpanel>
      )}

      {panel === 'history' && (
        <TrainingSubpanel title="Historial" onClose={() => setPanel(null)}>
          {/* Tarjeta de publicar: desde el historial, aparece arriba. */}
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
          {err && <p className="alert alert-error py-2 text-sm">{err}</p>}
          {msg && <p className="alert alert-success py-2 text-sm">{msg}</p>}

          <SectionTitle>Tu historial ({historyCount})</SectionTitle>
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
                        <p className="text-sm pulso-text-soft">{w.duration_min} min{w.distance_km ? ` · ${w.distance_km} km · ${paceMinKm(w.distance_km, w.duration_min)}` : ''}{w.steps ? ` · 👣 ${w.steps.toLocaleString('es-MX')} pasos` : ''}</p>
                        <p className="text-xs font-semibold pulso-primary-text">{openDetail === w.id ? 'Ocultar detalle' : 'Ver detalle'}</p>
                      </button>
                      <button type="button" className="flex min-h-11 shrink-0 items-center px-2 text-sm font-semibold text-error underline" onClick={async () => { await deleteWorkout(w.id); onRefresh() }}>Borrar</button>
                    </div>
                    {openDetail === w.id && (
                      <div className="mt-2 space-y-2">
                        <WorkoutPostCard sport={w.sport} distanceKm={w.distance_km} durationMin={w.duration_min} steps={w.steps} route={w.route} />
                        {userNotes && <p className="text-sm pulso-text-soft">{userNotes}</p>}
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
              final del historial — es de uso ocasional. */}
          <details className="rounded-box bg-base-200 p-4 shadow-xs">
            <summary className="flex min-h-11 cursor-pointer items-center font-bold text-base-content">⋯ Más opciones: importar entrenamientos</summary>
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
        </TrainingSubpanel>
      )}
    </>
  )
}
