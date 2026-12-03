// Secciones de entrenamiento (Entrenador IA, registro manual,
// historial e importar): extraídas de Train.tsx sin reescribir
// lógica (decisión dashboard #2, spec
// docs/spec-entrenar-limpio-brujula.md). Viven en Perfil ›
// Entrenamiento; Entrenar queda solo con mapa + grabar. La tarjeta
// de publicar tras guardar GPS se queda en Train (R1 de la spec:
// duplicación pequeña y deliberada, no unificar en este lote).
import { useState } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { SPORTS } from '../lib/types'
import { createPost, deleteWorkout, logWorkout } from '../lib/store'
import { buildRoutePostText, findRoutePost, parseRoutePost } from '../lib/routeShare'
import { formatDate, paceMinKm, todayISO } from '../lib/utils'
import CoachPlan from './CoachPlan'
import ImportWorkout from './ImportWorkout'
import ImportWatch from './ImportWatch'
import PublishWorkoutCard from './PublishWorkoutCard'
import type { PublishVisibility } from './PublishWorkoutCard'
import WorkoutPostCard from './WorkoutPostCard'
import { Empty, SectionTitle, inputCls, selectCls } from './ui'

export default function TrainingSections({ profile, workouts, posts, onRefresh, onSavedGoHome }: { profile: Profile; workouts: Workout[]; posts: Post[]; onRefresh: () => void; /** A4 (igual que en Train): al confirmar/cerrar la tarjeta de publicar, ir a Inicio. */ onSavedGoHome?: () => void }) {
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

  return (
    <div className="space-y-4">
      {/* Tarjeta de publicar: desde el historial, aparece arriba de
          las secciones. */}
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
          final, después del historial — es de uso ocasional. */}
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
    </div>
  )
}
