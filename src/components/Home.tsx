import type { MutableRefObject } from 'react'
import type { Post, Profile, SessionItem, Workout } from '../lib/types'
import { formatDate, weekdayName } from '../lib/utils'
import { PulsoCard, SectionTitle, StatRow } from './ui'
import TodaySteps from './TodaySteps'
import { CommunityFeed } from './Community'
import type { SearchBackHandle } from './Search'
import { IconPlay } from './icons'

const SPORT_EMOJI: Record<string, string> = {
  running: '🏃', correr: '🏃', caminata: '🚶', pádel: '🎾', padel: '🎾',
  crossfit: '💪', ciclismo: '🚴', surf: '🏄', natación: '🏊', gym: '🏋️',
}
function sportEmoji(sport: string) {
  const key = sport.toLowerCase()
  return SPORT_EMOJI[key] || '🏅'
}

export default function Home({ profile, sessions, workouts, posts, onRefresh, guest = false, onNeedAccount, onGoSessions, onGoTrain, backButtonRef, gpsActive = false }: {
  profile: Profile
  sessions: SessionItem[]
  workouts: Workout[]
  /** Publicaciones de la comunidad: el feed de Inicio lee los mismos
   *  posts que alimentaba Publicaciones (ya cargados por App). */
  posts: Post[]
  onRefresh: () => void
  guest?: boolean
  onNeedAccount?: () => void
  onGoSessions: () => void
  onGoTrain: () => void
  /** Botón atrás (patrón ref de Search, spec §3.4): si hay un perfil
   *  abierto desde el feed, atrás lo cierra antes de salir. */
  backButtonRef?: MutableRefObject<SearchBackHandle | null>
  /** Grabación GPS activa: la hoja PublicProfile del feed sube 52 px (Fase 5, 6b). */
  gpsActive?: boolean
}) {
  // Fecha LOCAL del dispositivo (no UTC): en Cancún (UTC-5) con
  // toISOString() el día cambiaba a las 19:00 y una sesión de hoy
  // desaparecía de «Tu próxima sesión».
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const upcoming = sessions
    .filter((s) => s.date >= today)
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
    .slice(0, 3)
  const nextSession = upcoming[0]
  const week = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
  const todayIdx = (new Date().getDay() + 6) % 7

  // Esta semana, estilo Strava: distancia y duración de la semana
  // (lunes a domingo), km por semana de las últimas 12, serie de
  // semanas seguidas y mejores marcas. Todo se calcula con los
  // entrenamientos guardados (GPS y manuales). El mejor 5 km se
  // estima con el mejor ritmo (5 × ritmo) de carreras de 5 km o
  // más; el desnivel no se muestra porque PULSO no guarda altura.
  const mondayOf = (d: Date) => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); x.setHours(12, 0, 0, 0); return x }
  const toISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const mondayISO = (dateStr: string) => toISODate(mondayOf(new Date(dateStr + 'T12:00:00')))
  const thisMonday = mondayOf(new Date())
  const thisMondayISO = toISODate(thisMonday)
  const weekWorkouts = workouts.filter((w) => mondayISO(w.date) === thisMondayISO)
  // Días activos de ESTA semana (antes salía de todo el historial y
  // una corrida de hace 15 días seguía pintando MA/JU en rosa).
  const trainedDays = new Set(weekWorkouts.map((w) => (new Date(w.date + 'T12:00:00').getDay() + 6) % 7))
  const weekKm = weekWorkouts.reduce((s, w) => s + (w.distance_km ?? 0), 0)
  const weekMin = weekWorkouts.reduce((s, w) => s + (w.duration_min || 0), 0)
  const last12Mondays = Array.from({ length: 12 }, (_, i) => { const m = new Date(thisMonday); m.setDate(m.getDate() - (11 - i) * 7); return m })
  const weekKmByWeek = last12Mondays.map((m) => {
    const iso = toISODate(m)
    return workouts.filter((w) => mondayISO(w.date) === iso).reduce((s, w) => s + (w.distance_km ?? 0), 0)
  })
  const weekHasWorkout = last12Mondays.map((m) => {
    const iso = toISODate(m)
    return workouts.some((w) => mondayISO(w.date) === iso)
  })
  // Serie: semanas seguidas con al menos un entrenamiento. Si esta
  // semana aún no entrena, se mide hasta la semana pasada.
  let streakWeeks = 0
  {
    let j = weekHasWorkout[11] ? 11 : 10
    while (j >= 0 && weekHasWorkout[j]) { streakWeeks++; j-- }
  }
  const isRun = (s: string) => ['correr', 'running', 'run'].includes(s.toLowerCase())
  const isBike = (s: string) => ['ciclismo', 'cycling', 'bici'].includes(s.toLowerCase())
  const paces = (pred: (s: string) => boolean, minKm: number) => workouts
    .filter((w) => (w.distance_km ?? 0) >= minKm && pred(w.sport))
    .map((w) => (w.duration_min || 0) / (w.distance_km || 1))
    .filter((p) => p > 0)
    .sort((a, b) => a - b)
  const runPaces = paces(isRun, 5)
  const bikePaces = paces(isBike, 5)
  const fmtPace = (p: number) => { const m = Math.floor(p); const s = Math.round((p - m) * 60); return `${m}:${String(s).padStart(2, '0')}` }
  const fmt5k = (p: number) => { const t = Math.round(p * 5 * 60); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` }
  const fmtKm = (km: number) => { const r = Math.round(km * 10) / 10; return `${r % 1 === 0 ? r : r.toFixed(1)} km` }
  const fmtDur = (min: number) => {
    const m = Math.round(min)
    if (m < 60) return `${m} min`
    const h = Math.floor(m / 60); const rest = m % 60
    return rest === 0 ? `${h} h` : `${h} h ${rest} min`
  }
  const bestMarks: { label: string; value: string }[] = []
  if (runPaces[0]) bestMarks.push({ label: 'Mejor 5 km', value: fmt5k(runPaces[0]) })
  if (runPaces[1]) bestMarks.push({ label: 'Segundo 5 km', value: fmt5k(runPaces[1]) })
  if (runPaces[0]) bestMarks.push({ label: 'Mejor ritmo corriendo', value: `${fmtPace(runPaces[0])} min/km` })
  if (bikePaces[0]) bestMarks.push({ label: 'Mejor ritmo en bici', value: `${fmtPace(bikePaces[0])} min/km` })
  const maxWeekKm = Math.max(...weekKmByWeek, 1)
  const monthShort = (d: Date) => d.toLocaleDateString('es-MX', { month: 'short' }).replace('.', '').toUpperCase()

  return (
    <div className="space-y-4">
      {/* Saludo sin avatar: el avatar vive en el encabezado de App
          (botón a Perfil); aquí quedaba duplicado (B4). */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wider pulso-text-soft">{profile.zone}</p>
          <h2 className="truncate text-2xl font-black text-base-content">Hola, {profile.name} 👋</h2>
        </div>
      </div>

      {/* Diseño 5 pestañas (maqueta aprobada): próxima sesión real
          y progreso de la semana tras el saludo. «Me apunto» lleva
          a Sesiones, donde vive el RSVP real; en invitado pide
          cuenta. El progreso cuenta días con entrenamiento de
          ESTA semana (lunes a domingo), sin inventar metas. */}
      {nextSession ? (
        <PulsoCard>
          <p className="text-xs font-bold uppercase tracking-wider pulso-text-soft">Tu próxima sesión</p>
          <div className="mt-2 flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-base-200 text-2xl">
              {sportEmoji(nextSession.sport)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-black text-base-content">{nextSession.title}</p>
              <p className="text-sm pulso-text-soft">
                {weekdayName(nextSession.date)} {formatDate(nextSession.date)} · {nextSession.time} · {nextSession.place}
              </p>
              <p className="text-sm pulso-text-soft">Con {nextSession.host_name} · {nextSession.zone}</p>
            </div>
          </div>
          <button
            onClick={() => (guest ? onNeedAccount?.() : onGoSessions())}
            className="pulso-press mt-3 min-h-11 w-full rounded-full py-3 font-black shadow-md"
            style={{ background: 'var(--pulso-primary)', color: 'var(--pulso-on-primary)' }}
          >
            Me apunto
          </button>
        </PulsoCard>
      ) : (
        <PulsoCard className="!py-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold uppercase tracking-wider pulso-text-soft">Tu próxima sesión</p>
              <p className="mt-0.5 text-sm pulso-text-soft">No hay sesiones próximas.</p>
            </div>
            <button
              onClick={() => (guest ? onNeedAccount?.() : onGoSessions())}
              className="pulso-press min-h-11 shrink-0 rounded-full px-4 text-sm font-black"
              style={{ background: 'var(--pulso-primary)', color: 'var(--pulso-on-primary)' }}
            >
              Crear sesión
            </button>
          </div>
        </PulsoCard>
      )}
      {/* Tu semana (antes dos tarjetas: «Tu semana» + «Esta semana»):
          días activos, StatRow con distancia / duración /
          entrenamientos (el número de la tarjeta «🏅 Entrenamientos»
          vive aquí), gráfica de 12 semanas y mejores marcas. La
          lógica y los datos no cambian. */}
      <PulsoCard>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="font-black text-base-content">Tu semana</p>
          <div className="flex flex-wrap justify-end gap-1.5">
            <span className="rounded-full bg-base-200 px-2.5 py-1 text-xs font-bold pulso-text-soft">{trainedDays.size} {trainedDays.size === 1 ? 'día activo' : 'días activos'} · {trainedDays.size}/7</span>
          </div>
        </div>
        {/* Días L–D como la maqueta final: pastillas a todo el ancho,
            rosa el día entrenado y hoy marcado. Mismos datos. */}
        <div className="flex gap-1.5">
          {week.map((d, i) => (
            <div
              key={d} title={d}
              style={trainedDays.has(i) ? { background: 'var(--pulso-primary)', color: 'var(--pulso-on-primary)' } : i === todayIdx ? { ['--tw-ring-color' as string]: 'var(--pulso-primary)' } : undefined}
              className={`flex-1 rounded-xl py-2 text-center text-xs font-black shadow-sm ${trainedDays.has(i) ? '' : i === todayIdx ? 'bg-base-200 text-base-content ring-2' : 'bg-base-200 pulso-text-soft'}`}
            >
              {d.slice(0, 1).toUpperCase()}
            </div>
          ))}
        </div>
        {/* Serie una sola vez, como la maqueta (antes chip + línea
            duplicados, compuerta ronda 1). Mismo cálculo. */}
        <p className="mt-2 text-sm pulso-text-soft">
          Serie · {streakWeeks} {streakWeeks === 1 ? 'semana' : 'semanas'}{maxWeekKm > 1 ? ` · tu mejor semana: ${fmtKm(maxWeekKm)}` : ''}
        </p>
        <StatRow
          className="mt-3"
          items={[
            { label: 'Distancia', value: Math.round(weekKm * 10) / 10, unit: 'km' },
            { label: 'Duración', value: fmtDur(weekMin) },
            { label: 'Entrenamientos', value: weekWorkouts.length },
          ]}
        />
        {weekKm === 0 && weekMin > 0 && (
          <p className="mt-2 text-xs pulso-text-soft">Tienes minutos esta semana sin distancia GPS registrada.</p>
        )}
        {weekKmByWeek.some((v) => v > 0) ? (
          <>
            <p className="mb-1 mt-4 text-xs font-bold uppercase tracking-wider pulso-text-soft">Últimas 12 semanas · km por semana</p>
            <div className="flex h-24 items-end gap-1" role="img" aria-label={`Kilómetros por semana, últimas 12 semanas. Mejor semana ${fmtKm(maxWeekKm)}.`}>
              {weekKmByWeek.map((km, i) => (
                <div key={i} className="flex flex-1 flex-col items-center justify-end gap-1 self-stretch">
                  <div
                    title={`${fmtKm(km)}`}
                    className="w-full rounded-t-md"
                    style={{
                      height: `${Math.max(4, (km / maxWeekKm) * 100)}%`,
                      // Semana actual rosa sólida; pasadas con token
                      // propio: lila sólido en claro (el 55% daba
                      // 1.77:1, casi invisible) y atenuado en oscuro
                      // para no tapar la semana actual.
                      background: i === 11 ? 'var(--pulso-primary)' : 'var(--pulso-chart-past)',
                    }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[10px] font-bold uppercase pulso-text-soft">
              <span>{monthShort(last12Mondays[0])}</span>
              <span>Mejor: {fmtKm(maxWeekKm)}</span>
              <span>{monthShort(last12Mondays[11])}</span>
            </div>
          </>
        ) : (
          <p className="mt-4 rounded-xl bg-base-200 p-2 text-sm pulso-text-soft">Aún no hay kilómetros registrados en las últimas 12 semanas.</p>
        )}
        <p className="mb-2 mt-4 font-black text-base-content">Mejores tiempos</p>
        {bestMarks.length === 0 ? (
          <p className="text-sm pulso-text-soft">Sin marcas todavía: graba con GPS y aquí verás tu mejor ritmo y 5 km.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {bestMarks.map((m) => (
              <div key={m.label} className="rounded-2xl bg-base-200 px-3 py-2">
                <p className="text-[11px] font-bold uppercase tracking-wider pulso-text-soft">{m.label}</p>
                <p className="text-lg font-black tabular-nums text-base-content">{m.value}</p>
              </div>
            ))}
          </div>
        )}
        <p className="mt-3 text-xs pulso-text-soft">El 5 km se estima con tu mejor ritmo. Sin desnivel: PULSO no guarda altura.</p>
      </PulsoCard>

      {/* Entrenar: botón destacado, se conserva tal cual. */}
      <button onClick={onGoTrain} className="pulso-press flex min-h-11 w-full items-center justify-center gap-2 rounded-3xl py-4 text-lg font-black shadow-lg"
        style={{ background: 'var(--pulso-primary)', color: 'var(--pulso-on-primary)' }}>
        <IconPlay className="h-6 w-6" /> Entrenar con GPS
      </button>

      {/* Pasos hoy (contador del sistema). */}
      <TodaySteps />

      {/* Feed de actividades de la comunidad (Descubrir por defecto:
          todo público; sin Segmented Siguiendo/Descubrir hasta que
          exista el grafo de seguimiento). */}
      <div className="space-y-2">
        <SectionTitle>De tu comunidad</SectionTitle>
        <CommunityFeed
          profile={profile} posts={posts} workouts={workouts} onRefresh={onRefresh}
          guest={guest} onNeedAccount={onNeedAccount} backButtonRef={backButtonRef} gpsActive={gpsActive}
        />
      </div>

    </div>
  )
}
