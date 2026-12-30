// Panel de administración — solo lo ve el dueño (ver isAdminUser en
// store.ts: su correo, o is_admin = true en la base). Nadie más ve
// esta pestaña. Los correos de otros usuarios NO se muestran: para
// moderar bastan nombre, zona y deportes. Las estadísticas de
// entrenamientos de todos requieren la política "admins ven
// entrenamientos" (schema.sql): si aún no se corrió el esquema
// nuevo en Supabase, el panel avisa que solo ve los propios.
import { useEffect, useState } from 'react'
import type { AuthUser, Business, Post, Profile, SessionItem, Workout } from '../lib/types'
import { ZONES } from '../lib/types'
import { deletePost, deleteSession, mode, setUserBlocked, updateProfileAsAdmin } from '../lib/store'
import { formatDate } from '../lib/utils'
import { postDisplayText } from '../lib/routeShare'
import { getLiveUpdateInfo, getLastLiveUpdateCheck, listLiveUpdateBundles, LIVE_UPDATES_CHANNEL, LIVE_UPDATES_ENDPOINT, type LiveUpdateBundle, type LiveUpdateCheck, type LiveUpdateInfo } from '../lib/liveUpdates'
import { getMapDiag, type MapDiagEvent } from '../lib/map/mapLoad'
import { Avatar, PulsoBtn, PulsoCard, Empty, Tag, inputCls, selectCls } from './ui'

export default function AdminPanel({
  profiles, sessions, posts, businesses, allWorkouts, dbAdmin, onRefresh, adminUser, adminProfile, currentUserId,
}: {
  profiles: Profile[]
  sessions: SessionItem[]
  posts: Post[]
  businesses: Business[]
  allWorkouts: Workout[]
  /** is_admin en la base (distinto del acceso por correo del dueño). */
  dbAdmin: boolean
  onRefresh: () => void
  /** El admin que está usando el panel (para no bloquearse a sí mismo). */
  adminUser: AuthUser
  adminProfile: Profile
  currentUserId: string
}) {
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [blockConfirmId, setBlockConfirmId] = useState<string | null>(null)
  // Edición de perfil (admin): nombre, zona y bio. Correo y contraseña
  // no se editan desde el panel.
  const [editing, setEditing] = useState<Profile | null>(null)
  const [editName, setEditName] = useState('')
  const [editZone, setEditZone] = useState('')
  const [editBio, setEditBio] = useState('')
  const totalKm = allWorkouts.reduce((s, w) => s + (w.distance_km || 0), 0)
  // Versión web activa (Live Updates, Fase 1): si corre la del APK
  // o un paquete OTA, con su número. En web no hay plugin nativo.
  const [liveInfo, setLiveInfo] = useState<LiveUpdateInfo | null>(null)
  // Diagnóstico Live Updates (Fase 3): última verificación y paquetes
  // guardados en el teléfono, para ver por qué un paquete no llega.
  const [liveCheck, setLiveCheck] = useState<LiveUpdateCheck | null>(null)
  const [liveBundles, setLiveBundles] = useState<LiveUpdateBundle[]>([])
  // Diagnóstico de carga del mapa (1.0.39, solo pruebas): marcas
  // locales de intento/style.load/primer tile/errores con tiempos.
  // Sin ubicación precisa ni secretos; solo lo ve el dueño aquí.
  const [mapDiag, setMapDiag] = useState<MapDiagEvent[]>(() => getMapDiag())
  useEffect(() => {
    let alive = true
    void getLiveUpdateInfo().then((info) => { if (alive) setLiveInfo(info) }).catch(() => undefined)
    setLiveCheck(getLastLiveUpdateCheck())
    void listLiveUpdateBundles().then((b) => { if (alive) setLiveBundles(b) }).catch(() => undefined)
    return () => { alive = false }
  }, [])

  async function removeSession(id: string) {
    setErr(''); setMsg('')
    try {
      await deleteSession(id)
      setMsg('Sesión eliminada.')
      setConfirmId(null)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo eliminar la sesión.') }
  }
  async function removePost(id: string) {
    setErr(''); setMsg('')
    try {
      await deletePost(id)
      setMsg('Publicación eliminada.')
      setConfirmId(null)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo eliminar la publicación.') }
  }

  function startEdit(p: Profile) {
    setErr(''); setMsg('')
    setEditing(p)
    setEditName(p.name)
    setEditZone(p.zone)
    setEditBio(p.bio || '')
  }

  async function saveEdit() {
    if (!editing) return
    setErr(''); setMsg('')
    try {
      await updateProfileAsAdmin(adminUser, adminProfile, editing, { name: editName, zone: editZone, bio: editBio })
      setMsg(`Perfil de ${editName.trim()} actualizado.`)
      setEditing(null)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo guardar el perfil.') }
  }

  async function toggleBlock(p: Profile) {
    setErr(''); setMsg('')
    try {
      await setUserBlocked(adminUser, adminProfile, p, !p.is_blocked)
      setMsg(p.is_blocked ? `${p.name} desbloqueado: ya puede crear sesiones, publicar y apuntarse.` : `${p.name} bloqueado: ya no puede crear sesiones, publicar ni apuntarse.`)
      setBlockConfirmId(null)
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo cambiar el bloqueo.') }
  }

  const stats: { label: string; value: string }[] = [
    { label: 'Usuarios', value: String(profiles.length) },
    { label: 'Sesiones', value: String(sessions.length) },
    { label: 'Entrenamientos', value: String(allWorkouts.length) },
    { label: 'Km totales', value: totalKm.toFixed(1) },
    { label: 'Publicaciones', value: String(posts.length) },
    { label: 'Negocios', value: String(businesses.length) },
  ]

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">🛠️ Administración</h2>
      <p className="text-sm text-base-content/70">Solo tú ves este panel. Aquí ves cómo va PULSO y puedes moderar sesiones y publicaciones, bloquear usuarios y editar sus perfiles.</p>
      {mode === 'supabase' && !dbAdmin && (
        <p role="alert" className="alert alert-warning rounded-3xl text-sm font-semibold shadow-md">
          ⚠️ Entras al panel por ser el dueño, pero en la base aún no tienes el permiso de admin: para ver los entrenamientos de todos, borrar sesiones o publicaciones de otros y bloquear o editar usuarios, corre en el SQL Editor de Supabase la migración supabase/migration_admin_flags.sql (y las demás migraciones nuevas). Sin eso, esas acciones pueden fallar.
        </p>
      )}
      {err && <p role="alert" className="alert alert-error rounded-3xl text-sm shadow-md">{err}</p>}
      {msg && <p role="alert" className="alert alert-success rounded-3xl text-sm shadow-md">{msg}</p>}

      <div className="grid grid-cols-3 gap-2 text-center">
        {stats.map((s) => (
          <PulsoCard key={s.label} className="p-3">
            <p className="text-xl font-black text-base-content">{s.value}</p>
            <p className="text-xs text-base-content/70">{s.label}</p>
          </PulsoCard>
        ))}
      </div>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">📦 Versión web (Live Updates)</h3>
        {liveInfo ? (
          <p className="text-sm text-base-content/70">
            {liveInfo.source === 'ota'
              ? `Paquete OTA · ${liveInfo.version}`
              : liveInfo.source === 'builtin'
                ? `APK (built-in) · ${liveInfo.version}`
                : `Web (navegador) · ${liveInfo.version}`}
            {liveInfo.source !== 'web' && ` · canal ${LIVE_UPDATES_CHANNEL}`}
          </p>
        ) : (
          <p className="text-sm text-base-content/70">Consultando…</p>
        )}
        <p className="mt-1 text-xs text-base-content/70">{LIVE_UPDATES_ENDPOINT}</p>
        <p className="mt-1 text-xs text-base-content/70">
          {liveCheck
            ? `Última verificación: ${liveCheck.status}${liveCheck.version ? ` · ${liveCheck.version}` : ''}${liveCheck.error ? ` · ${liveCheck.error}` : ''}`
            : 'Última verificación: aún no se ha hecho en esta sesión.'}
        </p>
        <p className="mt-1 text-xs text-base-content/70">
          {liveBundles.length > 0
            ? `Paquetes en el teléfono: ${liveBundles.map((b) => `${b.version} · ${b.status}`).join(' | ')}`
            : 'Paquetes en el teléfono: solo el del APK.'}
        </p>
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">🗺️ Diagnóstico del mapa</h3>
        <p className="mb-2 text-xs text-base-content/70">
          Últimas marcas del mapa en este teléfono (pruebas): mapa creado, visibilidad, estilo, primer tile, errores y tiempos. Sin ubicación ni secretos.
        </p>
        {mapDiag.length === 0 ? (
          <p className="text-sm text-base-content/70">Aún sin marcas: abre Entrenar o Sesiones y vuelve aquí.</p>
        ) : (
          <ul className="space-y-1">
            {[...mapDiag].slice(-20).reverse().map((e, i) => (
              <li key={`${e.t}-${i}`} className="flex flex-wrap gap-x-2 text-xs text-base-content/80">
                <span className="font-mono">{new Date(e.t).toLocaleTimeString('es-MX', { hour12: false })}</span>
                <span className="font-bold text-base-content">{e.kind}</span>
                {e.attempt !== undefined && <span>intento {e.attempt}</span>}
                {e.ms !== undefined && <span>{(e.ms / 1000).toFixed(1)} s</span>}
                {e.status !== undefined && <span>status {e.status}</span>}
                {e.note && <span>{e.note}</span>}
              </li>
            ))}
          </ul>
        )}
        <button
          className="mt-2 min-h-11 rounded-full bg-base-200 px-4 py-1.5 text-xs font-bold text-base-content"
          onClick={() => setMapDiag(getMapDiag())}
        >
          Actualizar diagnóstico
        </button>
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">👥 Usuarios ({profiles.length})</h3>
        <p className="mb-2 text-xs text-base-content/70">Bloquear: el usuario sigue entrando y viendo la app, pero no puede crear sesiones, publicar ni apuntarse. El admin no puede bloquearse a sí mismo ni a otro admin.</p>
        {profiles.length === 0 ? <Empty text="Aún no hay usuarios." /> : (
          <ul className="space-y-2">
            {profiles.map((p) => {
              const isSelf = p.id === currentUserId
              const canBlock = !isSelf && !p.is_admin
              return (
                <li key={p.id} className="rounded-xl bg-base-200 p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Avatar name={p.name} size={36} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold">
                        {p.name}{' '}
                        {p.is_admin ? <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-base-content">Admin</span> : null}{' '}
                        {p.is_blocked ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">🚫 Bloqueado</span> : null}
                      </p>
                      <p className="text-xs text-base-content/70">{p.zone}{p.sports.length ? ` · ${p.sports.map((s) => s.sport).join(', ')}` : ''}</p>
                    </div>
                    <div className="flex gap-1">
                      {(!p.is_admin || isSelf) && (
                        <button className="rounded-full bg-base-100 px-3 py-1.5 text-xs font-bold text-base-content" onClick={() => startEdit(p)}>Editar</button>
                      )}
                      {canBlock && blockConfirmId !== p.id && (
                        <button className="rounded-full bg-red-100 px-3 py-1.5 text-xs font-bold text-red-700" onClick={() => setBlockConfirmId(p.id)}>
                          {p.is_blocked ? 'Desbloquear' : 'Bloquear'}
                        </button>
                      )}
                      {canBlock && blockConfirmId === p.id && (
                        <span className="flex gap-1">
                          <button className="rounded-full bg-pulso px-3 py-1.5 text-xs font-bold text-night" onClick={() => void toggleBlock(p)}>{p.is_blocked ? 'Sí, desbloquear' : 'Sí, bloquear'}</button>
                          <button className="rounded-full bg-base-100 px-3 py-1.5 text-xs font-bold text-base-content" onClick={() => setBlockConfirmId(null)}>Cancelar</button>
                        </span>
                      )}
                    </div>
                  </div>
                  {editing?.id === p.id && (
                    <div className="mt-3 space-y-2 rounded-xl bg-base-100 p-3">
                      <p className="text-sm font-bold">Editar perfil de {p.name}</p>
                      <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Nombre" aria-label="Nombre" />
                      <select className={selectCls} value={editZone} onChange={(e) => setEditZone(e.target.value)} aria-label="Zona">
                        {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
                      </select>
                      <textarea className={inputCls} value={editBio} onChange={(e) => setEditBio(e.target.value)} placeholder="Bio (opcional)" rows={2} aria-label="Bio" />
                      <p className="text-xs text-base-content/70">El correo y la contraseña no se cambian desde el panel.</p>
                      <div className="flex gap-2">
                        <PulsoBtn variant="teal" className="flex-1" onClick={() => void saveEdit()}>Guardar cambios</PulsoBtn>
                        <PulsoBtn variant="ghost" className="flex-1" onClick={() => setEditing(null)}>Cancelar</PulsoBtn>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">📅 Sesiones ({sessions.length})</h3>
        {sessions.length === 0 ? <Empty text="No hay sesiones." /> : (
          <ul className="space-y-2">
            {sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-base-200 p-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">{s.title}</p>
                  <p className="text-xs text-base-content/70">{s.sport} · {formatDate(s.date)} {s.time} · {s.place} · por {s.host_name}</p>
                </div>
                {confirmId === s.id ? (
                  <span className="flex gap-1">
                    <button className="rounded-full bg-pulso px-3 py-1.5 text-xs font-bold text-night" onClick={() => void removeSession(s.id)}>Sí, borrar</button>
                    <button className="rounded-full bg-base-100 px-3 py-1.5 text-xs font-bold text-base-content" onClick={() => setConfirmId(null)}>Cancelar</button>
                  </span>
                ) : (
                  <button className="text-xs font-bold text-red-600 underline" onClick={() => setConfirmId(s.id)}>Eliminar</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">💬 Publicaciones ({posts.length})</h3>
        {posts.length === 0 ? <Empty text="No hay publicaciones." /> : (
          <ul className="space-y-2">
            {posts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start gap-2 rounded-xl bg-base-200 p-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold">{p.author_name}</p>
                  {/* Un recorrido muestra su nota (o su resumen), nunca el marcador con la ruta codificada. */}
                  <p className="text-sm text-base-content/70">{postDisplayText(p.text)}</p>
                </div>
                {confirmId === p.id ? (
                  <span className="flex gap-1">
                    <button className="rounded-full bg-pulso px-3 py-1.5 text-xs font-bold text-night" onClick={() => void removePost(p.id)}>Sí, borrar</button>
                    <button className="rounded-full bg-base-100 px-3 py-1.5 text-xs font-bold text-base-content" onClick={() => setConfirmId(null)}>Cancelar</button>
                  </span>
                ) : (
                  <button className="text-xs font-bold text-red-600 underline" onClick={() => setConfirmId(p.id)}>Eliminar</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">🏪 Negocios ({businesses.length})</h3>
        {businesses.length === 0 ? <Empty text="No hay negocios registrados." /> : (
          <ul className="space-y-2">
            {businesses.map((b) => (
              <li key={b.id} className="rounded-xl bg-base-200 p-2">
                <p className="text-sm font-bold">{b.name}</p>
                <p className="text-xs text-base-content/70">{b.kind} · {b.zone}</p>
                {b.description && <p className="text-xs text-base-content/70">{b.description}</p>}
              </li>
            ))}
          </ul>
        )}
      </PulsoCard>

      <PulsoCard>
        <h3 className="mb-2 text-lg font-bold">🏃 Entrenamientos recientes</h3>
        {allWorkouts.length === 0 ? <Empty text={mode === 'supabase' && !dbAdmin ? 'Sin permiso de admin en la base solo se ven los tuyos (corre el esquema nuevo).' : 'Aún no hay entrenamientos.'} /> : (
          <ul className="space-y-1">
            {allWorkouts.slice(0, 20).map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Tag>{w.sport}</Tag>
                <span className="font-semibold">{formatDate(w.date)}</span>
                <span className="text-base-content/70">{w.duration_min} min{w.distance_km ? ` · ${w.distance_km} km` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </PulsoCard>

      <PulsoBtn variant="ghost" className="w-full" onClick={onRefresh}>Actualizar datos</PulsoBtn>
    </div>
  )
}
