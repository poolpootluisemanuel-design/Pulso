import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { AuthUser, Post, Profile, Workout } from '../lib/types'
import { DAYS, LEVELS, SPORTS, ZONES } from '../lib/types'
import { changePassword, clearFailedOp, deletePost, listFailedOps, saveProfile, signOut, type FailedOp } from '../lib/store'
import { computeStreak, detectZone } from '../lib/utils'
import { postDisplayText } from '../lib/routeShare'
import { isNative } from '../lib/native'
import { Avatar, ChipToggle, PulsoBtn, PulsoCard, Empty, Field, SectionTitle, StatRow, inputCls, selectCls } from './ui'
import PublicProfile from './PublicProfile'
import TrainingSections from './TrainingSections'
import type { SearchBackHandle } from './Search'

const FAILED_KIND_LABEL: Record<string, string> = {
  workout: 'Entrenamiento',
  session: 'Sesión',
  post: 'Publicación',
  rsvp: 'Apuntarse a sesión',
  profile: 'Perfil',
  plan: 'Plan de entrenamiento',
  'delete-workout': 'Borrar entrenamiento',
  'chat-message': 'Mensaje del chat',
}

export default function ProfileTab({ user, profile, posts, workouts, onRefresh, onSignOut, onShowTutorial, onShowPermissions, onGoAdmin, gpsActive = false, backButtonRef, onSavedGoHome }: { user: AuthUser; profile: Profile; posts: Post[]; /** Entrenamientos propios, ya cargados por App (NB5, Fase 5): ProfileTab ya no hace su propia query. */ workouts: Workout[]; onRefresh: () => void; onSignOut: () => void; onShowTutorial?: () => void; onShowPermissions?: () => void; onGoAdmin?: () => void; /** Grabación GPS activa: la hoja «Ver como me ven» sube 52 px (Fase 5, 6b). */ gpsActive?: boolean; /** Botón atrás (patrón ref de Search, spec §3.4): si la vista previa «Ver como me ven» está abierta, atrás la cierra (N8, Fase 5). */ backButtonRef?: MutableRefObject<SearchBackHandle | null>; /** A4 (igual que en Train): al publicar un recorrido desde el historial, ir a Inicio. */ onSavedGoHome?: () => void }) {
  const [name, setName] = useState(profile.name)
  const [zone, setZone] = useState(profile.zone)
  const [bio, setBio] = useState(profile.bio)
  const [beginner, setBeginner] = useState(profile.beginner)
  const [sports, setSports] = useState(profile.sports)
  const [availability, setAvailability] = useState<string[]>(profile.availability)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [zoneMsg, setZoneMsg] = useState('')
  const [zoneBusy, setZoneBusy] = useState(false)

  // "Detectar mi zona": toma tu GPS y pone la zona que corresponde
  // (Isla Mujeres, Cancún centro, Zona Hotelera…). Si no cae en
  // ninguna conocida, te deja elegir de la lista.
  function detectMyZone() {
    setZoneMsg('')
    if (!('geolocation' in navigator)) {
      setZoneMsg('Este teléfono o navegador no tiene GPS disponible.')
      return
    }
    setZoneBusy(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const z = detectZone(pos.coords.latitude, pos.coords.longitude)
        if (z) {
          setZone(z)
          setZoneMsg(`📍 Estás en ${z}. Toca "Guardar perfil" para que quede guardada.`)
        } else {
          setZoneMsg('No pude ubicar tu zona con el GPS, elige una de la lista.')
        }
        setZoneBusy(false)
      },
      () => {
        setZoneMsg('No se pudo tomar tu ubicación. Revisa el permiso de ubicación para este sitio.')
        setZoneBusy(false)
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  // Cosas que no se pudieron subir a la nube (fallaron 3 veces por
  // un motivo que no es la red): se muestran aquí con el motivo,
  // para no hacer creer que se guardaron. Se pueden descartar.
  const [failedOps, setFailedOps] = useState<FailedOp[]>(() => listFailedOps())
  // Vista previa "Ver como me ven": el mismo perfil público que ven
  // los demás en Comunidad, sin correo ni botones de editar.
  const [showPreview, setShowPreview] = useState(false)
  // Subpanel de Entrenamiento abierto (B1): lo abre TrainingSections
  // y ProfileTab lo cierra con el botón atrás.
  const [trainingPanelOpen, setTrainingPanelOpen] = useState(false)
  const trainingPanelRef = useRef<{ close: () => void } | null>(null)
  // Botón atrás (N8, Fase 5): avisar a App si la vista previa o un
  // subpanel de Entrenamiento está abierto y exponer cómo cerrarlo
  // sin desmontar Perfil (mismo patrón que Search y que el feed de
  // Inicio). El subpanel se cierra antes que la vista previa.
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: showPreview || trainingPanelOpen,
      closeSubview: () => {
        if (trainingPanelOpen) trainingPanelRef.current?.close()
        else setShowPreview(false)
      },
    }
    return () => { backButtonRef.current = null }
  }, [showPreview, trainingPanelOpen, backButtonRef])
  // Borrar una publicación propia: dos toques para confirmar.
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
  const myPosts = posts.filter((p) => p.profile_id === profile.id)

  // "Mis números" (spec §4.8.2): entrenamientos / km totales / racha.
  // NB5 (Fase 5): los entrenamientos llegan por props desde App
  // (que ya los carga con listWorkouts); el useEffect/loadStats de
  // aquí duplicaba la query en cada montaje de Perfil.
  const totalKm = workouts.reduce((s, w) => s + (w.distance_km || 0), 0)
  const streak = computeStreak(workouts)

  async function removePost(id: string) {
    setErr('')
    try {
      await deletePost(id)
      setDeleteConfirm(null)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo borrar la publicación.') }
  }

  function toggleSport(sport: string) {
    setSports((prev) =>
      prev.some((s) => s.sport === sport)
        ? prev.filter((s) => s.sport !== sport)
        : [...prev, { sport, level: 'principiante' as const }]
    )
  }
  function setLevel(sport: string, level: string) {
    setSports((prev) => prev.map((s) => (s.sport === sport ? { ...s, level: level as 'principiante' | 'intermedio' | 'avanzado' } : s)))
  }
  function toggleDay(d: string) {
    setAvailability((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]))
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setErr(''); setMsg('')
    try {
      await saveProfile({ ...profile, name: name.trim(), zone, bio: bio.trim(), beginner, sports, availability })
      setMsg('Perfil guardado.')
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo guardar.') }
  }

  async function changePw(e: React.FormEvent) {
    e.preventDefault()
    setErr(''); setMsg('')
    try {
      await changePassword(currentPw, newPw)
      setMsg('Contraseña cambiada.')
      setCurrentPw(''); setNewPw(''); setShowPw(false)
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo cambiar la contraseña.') }
  }

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">Mi perfil</h2>

      {/* (1) Cabecera de perfil */}
      <PulsoCard>
        <div className="flex items-center gap-3">
          <Avatar name={profile.name} size={56} />
          <div className="min-w-0">
            <p className="truncate text-lg font-bold">{profile.name}</p>
            <p className="text-sm pulso-text-soft">{profile.zone}</p>
            <p className="truncate text-sm pulso-text-soft">{user.email}</p>
          </div>
        </div>
        <PulsoBtn variant="teal" className="mt-3 w-full" onClick={() => setShowPreview(true)}>
          👀 Ver como me ven
        </PulsoBtn>
        <p className="mt-1 text-center text-xs pulso-text-soft">
          Así se ve tu perfil para los demás: sin tu correo y sin botones de editar.
        </p>
      </PulsoCard>

      {/* (2) Mis números */}
      <PulsoCard>
        <SectionTitle className="mb-2">Mis números</SectionTitle>
        <StatRow
          items={[
            { label: 'Entrenamientos', value: workouts.length },
            { label: 'Km totales', value: totalKm.toFixed(1), unit: 'km' },
            { label: 'Racha', value: streak, unit: 'días' },
          ]}
        />
      </PulsoCard>

      {/* (2b) Entrenamiento (B1): grupo de la maqueta — etiqueta
          ENTRENAMIENTO + «Nuevo lugar» y 3 filas que abren
          subpaneles a pantalla completa. TrainingSections renderiza
          su propio grupo; aquí ya no se vuelca nada en línea. */}
      <TrainingSections
        profile={profile}
        workouts={workouts}
        posts={posts}
        onRefresh={onRefresh}
        onSavedGoHome={onSavedGoHome}
        subpanelRef={trainingPanelRef}
        onSubpanelChange={setTrainingPanelOpen}
      />

      {/* (3) Mis publicaciones (misma lista compacta, piel nueva;
          se conserva el borrar en dos toques) */}
      <PulsoCard>
        <SectionTitle className="mb-2">Mis publicaciones ({myPosts.length})</SectionTitle>
        {myPosts.length === 0 ? (
          <Empty text="Aún no has publicado nada en Comunidad." />
        ) : (
          <ul className="space-y-2">
            {myPosts.map((p) => (
              <li key={p.id} className="rounded-xl bg-base-200 p-2">
                <p className="text-xs pulso-text-soft">{new Date(p.created_at).toLocaleString('es-MX')}</p>
                {/* Un recorrido muestra su nota (o su resumen), nunca el marcador con la ruta codificada. */}
                <p className="mt-0.5 text-sm">{postDisplayText(p.text)}</p>
                <button
                  className="mt-1 flex min-h-11 items-center text-xs font-bold text-error underline"
                  onClick={() => {
                    if (deleteConfirm === p.id) removePost(p.id)
                    else setDeleteConfirm(p.id)
                  }}
                >
                  {deleteConfirm === p.id ? '¿Seguro? Toca de nuevo para borrar' : 'Borrar'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </PulsoCard>

      {/* N8 (Fase 5): la hoja PublicProfile «Ver como me ven» está
          cableada al botón atrás con el patrón ref existente (ver
          arriba): atrás la cierra y Luis se queda en Perfil. */}
      {showPreview && (
        <PublicProfile
          profile={profile}
          posts={myPosts}
          title="Así te ven los demás"
          onClose={() => setShowPreview(false)}
          gpsActive={gpsActive}
        />
      )}

      {/* (4) Editar perfil */}
      <PulsoCard>
        <SectionTitle className="mb-3">Editar perfil</SectionTitle>
        <form onSubmit={save} className="space-y-3">
          <Field label="Nombre"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="Zona">
            <select className={selectCls} value={zone} onChange={(e) => setZone(e.target.value)}>{ZONES.map((z) => <option key={z}>{z}</option>)}</select>
          </Field>
          <div>
            <PulsoBtn type="button" variant="teal" className="w-full" onClick={detectMyZone} disabled={zoneBusy}>
              {zoneBusy ? 'Detectando tu zona…' : '📍 Detectar mi zona con GPS'}
            </PulsoBtn>
            {zoneMsg && <p className="mt-1 text-xs font-semibold text-base-content">{zoneMsg}</p>}
          </div>
          <Field label="Bio"><input className={inputCls} value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Cuéntanos cómo entrenas…" /></Field>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="h-5 w-5 accent-primary" checked={beginner} onChange={(e) => setBeginner(e.target.checked)} />
            🌱 Soy principiante (modo sin comparación)
          </label>
          <div>
            <p className="mb-1 text-sm font-medium text-base-content">Mis deportes y nivel</p>
            <div className="flex flex-wrap gap-2">
              {SPORTS.map((s) => (
                <ChipToggle key={s} selected={sports.some((x) => x.sport === s)} onClick={() => toggleSport(s)}>
                  {s}
                </ChipToggle>
              ))}
            </div>
            {sports.map((s) => (
              <div key={s.sport} className="mt-2 flex items-center gap-2">
                <span className="w-28 shrink-0 truncate text-sm font-semibold">{s.sport}</span>
                <select className={`${selectCls} min-w-0 flex-1`} value={s.level} onChange={(e) => setLevel(s.sport, e.target.value)}>
                  {LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              </div>
            ))}
          </div>
          <div>
            <p className="mb-1 text-sm font-medium text-base-content">Disponibilidad</p>
            <div className="flex flex-wrap gap-2">
              {DAYS.map((d) => (
                <ChipToggle key={d} selected={availability.includes(d)} onClick={() => toggleDay(d)}>
                  {d}
                </ChipToggle>
              ))}
            </div>
          </div>
          {err && <p role="alert" className="alert alert-error rounded-3xl text-sm shadow-md">{err}</p>}
          {msg && <p role="alert" className="alert alert-success rounded-3xl text-sm shadow-md">{msg}</p>}
          <PulsoBtn type="submit" variant="coral" className="w-full">Guardar perfil</PulsoBtn>
        </form>
        <div className="mt-4 border-t border-base-300 pt-3">
          <button className="flex min-h-11 items-center font-semibold text-base-content underline" onClick={() => setShowPw(!showPw)}>
            Cambiar mi contraseña
          </button>
          {showPw && (
            <form onSubmit={changePw} className="mt-3 space-y-2">
              <Field label="Contraseña actual"><input className={inputCls} type="password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} required /></Field>
              <Field label="Contraseña nueva"><input className={inputCls} type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} required /></Field>
              <PulsoBtn type="submit" variant="teal">Cambiar contraseña</PulsoBtn>
            </form>
          )}
        </div>
      </PulsoCard>

      {/* Fallos de sincronización: se conservan tal cual, solo piel. */}
      {failedOps.length > 0 && (
        <PulsoCard>
          <SectionTitle className="mb-1">⚠️ No se pudieron subir ({failedOps.length})</SectionTitle>
          <p className="mb-2 text-xs pulso-text-soft">
            Estas cosas fallaron 3 veces al subir a la nube por un motivo que no es tu internet. No se perdieron del teléfono, pero no están en tu cuenta. Revisa el motivo y descarta las que ya no importen.
          </p>
          <ul className="space-y-2">
            {failedOps.map((f) => (
              <li key={`${f.kind}-${f.failedAt}`} className="rounded-xl bg-error/10 p-2">
                <p className="text-sm font-bold text-error">{FAILED_KIND_LABEL[f.kind] || f.kind}</p>
                <p className="break-words text-xs text-error">{f.error}</p>
                <button
                  className="mt-1 flex min-h-11 items-center text-xs font-bold text-error underline"
                  onClick={() => {
                    clearFailedOp(f.id, f.failedAt)
                    setFailedOps(listFailedOps())
                  }}
                >
                  Descartar
                </button>
              </li>
            ))}
          </ul>
        </PulsoCard>
      )}

      {/* (5) Ayuda y sesión: filas con separadores, no botones gigantes apilados */}
      <PulsoCard>
        <SectionTitle className="mb-1">Ayuda y sesión</SectionTitle>
        <ul className="divide-y divide-base-300">
          <li>
            <button className="pulso-press flex min-h-11 w-full items-center justify-between py-3 text-left font-semibold text-base-content" onClick={() => onShowTutorial?.()}>
              <span>📖 Ver tutorial</span>
              <span className="pulso-text-soft">›</span>
            </button>
          </li>
          {isNative() && (
            <li>
              <button className="pulso-press flex min-h-11 w-full items-center justify-between py-3 text-left font-semibold text-base-content" onClick={() => onShowPermissions?.()}>
                <span>🔐 Dar todos los permisos</span>
                <span className="pulso-text-soft">›</span>
              </button>
            </li>
          )}
          {/* Administración: el Admin ya no es pestaña fija; se entra
              desde aquí (solo el dueño). No hay contenido embebido. */}
          {profile.is_admin === true && onGoAdmin && (
            <li>
              <button className="pulso-press flex min-h-11 w-full items-center justify-between py-3 text-left font-semibold text-base-content" onClick={onGoAdmin}>
                <span>🛠️ Administración</span>
                <span className="pulso-text-soft">›</span>
              </button>
            </li>
          )}
          <li>
            <button
              className="pulso-press flex min-h-11 w-full items-center justify-between py-3 text-left font-semibold text-error"
              onClick={async () => { await signOut(); onSignOut() }}
            >
              <span>Cerrar sesión</span>
              <span className="pulso-text-soft">›</span>
            </button>
          </li>
        </ul>
        <p className="mt-2 text-xs pulso-text-soft">
          El tutorial y los permisos solo salen solos la primera vez; desde aquí los puedes volver a abrir cuando quieras.
        </p>
      </PulsoCard>
    </div>
  )
}
