import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { addPostPulso, createPost, getProfile, isNetworkError, listPostPulsos, removePostPulso } from '../lib/store'
import { Avatar, ChipToggle, PulsoBtn, PulsoCard, inputCls } from './ui'
import PublicProfile from './PublicProfile'
import ActivityCard, { type PulsoInfo } from './ActivityCard'
import type { SearchBackHandle } from './Search'

// Grupos por deporte (chips arriba del feed): filtran las
// publicaciones que mencionan ese deporte. Las publicaciones no
// guardan deporte, así que el filtro busca la palabra en el texto;
// si nadie ha publicado de ese deporte, sale el aviso vacío.
const GROUP_SPORTS: { label: string; words: string[] }[] = [
  { label: 'Running', words: ['running', 'correr', 'corre', 'carrera', 'run'] },
  { label: 'Pádel', words: ['pádel', 'padel'] },
  { label: 'Ciclismo', words: ['ciclismo', 'bici', 'rodada', 'rodar'] },
  { label: 'CrossFit', words: ['crossfit', 'cross fit'] },
  { label: 'Caminata', words: ['caminata', 'caminar'] },
  { label: 'Surf', words: ['surf'] },
  { label: 'Natación', words: ['natación', 'natacion', 'nadar'] },
  { label: 'Gym', words: ['gym', 'gimnasio'] },
]

function pulsoError(e: unknown, giving: boolean): string {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase()
  if (/post_pulsos|schema cache|does not exist|relation/.test(m)) {
    return '¡Pulso! todavía no está disponible en el servidor. No se guardó nada.'
  }
  if (isNetworkError(e)) {
    return giving
      ? 'No se confirmó tu ¡Pulso!. Revisa tu conexión y recarga antes de reintentar.'
      : 'No se confirmó que se quitó tu ¡Pulso!. Revisa tu conexión y recarga antes de reintentar.'
  }
  return giving ? 'No se pudo dar tu ¡Pulso!. Inténtalo otra vez.' : 'No se pudo quitar tu ¡Pulso!. Inténtalo otra vez.'
}

function pulsoLoadError(e: unknown): string {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase()
  if (/post_pulsos|schema cache|does not exist|relation/.test(m)) {
    return 'No se pudieron cargar los ¡Pulso! porque todavía no están disponibles en el servidor.'
  }
  if (isNetworkError(e)) {
    return 'No se pudieron cargar los ¡Pulso!. Revisa tu conexión y reintenta.'
  }
  return 'No se pudieron cargar los ¡Pulso!. Inténtalo otra vez.'
}

interface CommunityFeedProps {
  profile: Profile
  posts: Post[]
  workouts: Workout[]
  onRefresh: () => void
  guest?: boolean
  onNeedAccount?: () => void
  /** Botón atrás (patrón ref de Search, spec §3.4): si hay un perfil
   *  abierto en el feed, atrás lo cierra antes de salir de la vista. */
  backButtonRef?: MutableRefObject<SearchBackHandle | null>
  /** Grabación GPS activa: la hoja PublicProfile sube 52 px (Fase 5, 6b). */
  gpsActive?: boolean
}

/** El feed de la comunidad (composer + filtro por deporte +
 *  ActivityCard): vive en Inicio desde la Fase 2 (D3) y es el mismo
 *  componente que usaba la sub-vista «Publicaciones» de Comunidad. */
export function CommunityFeed({ profile, posts, workouts, onRefresh, guest = false, onNeedAccount, backButtonRef, gpsActive = false }: CommunityFeedProps) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  // Publicando (doble toque): el botón se deshabilita mientras
  // createPost está en vuelo.
  const [saving, setSaving] = useState(false)
  // Grupo seleccionado: 'Todos' o un deporte. Filtra el feed por
  // las palabras de ese deporte en el texto de la publicación.
  const [group, setGroup] = useState('Todos')
  // Perfil público que se está viendo (desde el nombre/autor de una
  // publicación). Se lee con getProfile, que usa la vista
  // profiles_public (sin correo). Si no se encuentra, se muestra
  // lo mínimo que trae la publicación (nombre).
  const [viewProfile, setViewProfile] = useState<Profile | null>(null)
  const [viewLoading, setViewLoading] = useState(false)
  // ¡Pulso! real (etapa 5): conteos desde post_pulsos para las
  // publicaciones cargadas. null = cargando o no disponible; nunca
  // se muestra un 0 inventado mientras no se sabe.
  const postIdsKey = posts.map((p) => p.id).join(',')
  const [pulsoData, setPulsoData] = useState<{ key: string; map: Record<string, PulsoInfo> } | null>(null)
  const [pulsoLoadErr, setPulsoLoadErr] = useState<{ key: string; msg: string } | null>(null)
  const [pulsoReload, setPulsoReload] = useState(0)
  const [pulsoPending, setPulsoPending] = useState<Record<string, boolean>>({})
  const pulsoPendingRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!postIdsKey) return
    let alive = true
    listPostPulsos(postIdsKey.split(','))
      .then((rows) => {
        if (!alive) return
        const map: Record<string, PulsoInfo> = {}
        for (const id of postIdsKey.split(',')) map[id] = { count: 0, mine: false }
        for (const r of rows) {
          const info = map[r.post_id] ?? { count: 0, mine: false }
          info.count += 1
          if (!guest && r.profile_id === profile.id) info.mine = true
          map[r.post_id] = info
        }
        setPulsoData({ key: postIdsKey, map })
        setPulsoLoadErr(null)
      })
      .catch((e: unknown) => {
        if (alive) setPulsoLoadErr({ key: postIdsKey, msg: pulsoLoadError(e) })
      })
    return () => { alive = false }
  }, [postIdsKey, profile.id, guest, pulsoReload])

  const pulsoMap = pulsoData && pulsoData.key === postIdsKey ? pulsoData.map : null
  const pulsoErrMsg = pulsoLoadErr && pulsoLoadErr.key === postIdsKey ? pulsoLoadErr.msg : ''

  function setPulsoInfo(postId: string, info: PulsoInfo) {
    setPulsoData((prev) => {
      const base = prev && prev.key === postIdsKey ? prev.map : {}
      return { key: postIdsKey, map: { ...base, [postId]: info } }
    })
  }

  async function reconcilePulso(post: Post): Promise<PulsoInfo> {
    const rows = await listPostPulsos([post.id])
    const info: PulsoInfo = {
      count: rows.length,
      mine: rows.some((r) => r.profile_id === profile.id),
    }
    setPulsoInfo(post.id, info)
    return info
  }

  async function togglePulso(post: Post): Promise<boolean> {
    if (guest) { onNeedAccount?.(); return false }
    if (post.profile_id === profile.id) return false
    if (pulsoPendingRef.current.has(post.id)) return pulsoMap?.[post.id]?.mine ?? false
    const before: PulsoInfo = pulsoMap?.[post.id] ?? { count: 0, mine: false }
    const giving = !before.mine
    pulsoPendingRef.current.add(post.id)
    setPulsoPending((prev) => ({ ...prev, [post.id]: true }))
    // Optimista: el contador responde al toque; si la base
    // rechaza, se revierte (o se reconcilia con el conteo real).
    setPulsoInfo(post.id, {
      count: Math.max(0, before.count + (giving ? 1 : -1)),
      mine: giving,
    })
    try {
      if (giving) await addPostPulso(post.id, profile.id)
      else await removePostPulso(post.id, profile.id)
      // Conteo exacto tras confirmar (cubre ¡Pulso! de otros y
      // cualquier respuesta perdida que sí aterrizó).
      try {
        const exact = await reconcilePulso(post)
        return exact.mine
      } catch {
        return giving
      }
    } catch (e) {
      // La escritura pudo aterrizar aunque la respuesta se perdió
      // (timeout): el conteo real manda antes de afirmar un fallo.
      try {
        const exact = await reconcilePulso(post)
        if (exact.mine === giving) return giving
      } catch {
        setPulsoInfo(post.id, before)
        throw new Error(pulsoError(e, giving))
      }
      setPulsoInfo(post.id, before)
      throw new Error(pulsoError(e, giving))
    } finally {
      pulsoPendingRef.current.delete(post.id)
      setPulsoPending((prev) => ({ ...prev, [post.id]: false }))
    }
  }

  // Botón atrás: avisar a App si hay perfil abierto y exponer cómo
  // cerrarlo sin desmontar el feed (mismo patrón que Search).
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: viewProfile !== null,
      closeSubview: () => setViewProfile(null),
    }
    return () => { backButtonRef.current = null }
  }, [viewProfile, backButtonRef])

  async function openAuthor(p: Post) {
    setViewLoading(true)
    const found = await getProfile(p.profile_id)
    setViewProfile(found || {
      id: p.profile_id, name: p.author_name, email: '', zone: '', bio: '',
      beginner: false, sports: [], availability: [],
    })
    setViewLoading(false)
  }

  async function publish(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setErr('')
    // En modo invitado no se puede publicar: se pide crear cuenta.
    if (guest) { onNeedAccount?.(); return }
    setSaving(true)
    try {
      await createPost(profile.id, profile.name, text)
      setText('')
      onRefresh()
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'No se pudo publicar.') }
    finally { setSaving(false) }
  }

  const visiblePosts = group === 'Todos'
    ? posts
    : posts.filter((p) => {
        const t = p.text.toLowerCase()
        const words = GROUP_SPORTS.find((g) => g.label === group)?.words ?? []
        return words.some((w) => t.includes(w))
      })

  return (
    <div className="space-y-2">
      {/* Composer arriba del feed, con avatar propio. */}
      <PulsoCard>
        <form onSubmit={publish} className="space-y-2">
          <div className="flex items-start gap-2">
            <Avatar name={profile.name} size={48} />
            <textarea className={`${inputCls} resize-none border-base-300`} rows={3} value={text}
              onChange={(e) => setText(e.target.value)} placeholder="¿Qué entrenaste hoy?" />
          </div>
          {err && <p className="text-sm text-error">{err}</p>}
          <PulsoBtn type="submit" variant="coral" className="w-full" disabled={saving}>{saving ? 'Publicando…' : 'Publicar'}</PulsoBtn>
          {guest && (
            <p className="text-center text-xs font-semibold pulso-text-soft">
              Para publicar, crea tu cuenta gratis.
            </p>
          )}
        </form>
      </PulsoCard>

      {/* Grupos por deporte: píldoras horizontales con scroll. */}
      <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1" aria-label="Filtrar por deporte">
        {['Todos', ...GROUP_SPORTS.map((g) => g.label)].map((g) => (
          <ChipToggle key={g} selected={group === g} onClick={() => setGroup(g)} className="shrink-0">
            {g}
          </ChipToggle>
        ))}
      </div>

      {pulsoErrMsg && posts.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-3xl border border-base-300 bg-base-200 px-4 py-3">
          <p className="text-sm font-semibold text-base-content">{pulsoErrMsg}</p>
          <PulsoBtn variant="teal" size="sm" onClick={() => setPulsoReload((n) => n + 1)}>Reintentar</PulsoBtn>
        </div>
      )}
      {visiblePosts.length === 0 ? (
        <PulsoCard className="py-8 text-center">
          <p className="text-3xl" aria-hidden="true">⚡</p>
          <p className="mt-2 font-black text-base-content">
            {group === 'Todos' ? 'Aún no hay publicaciones' : `Aún no hay publicaciones en ${group}`}
          </p>
          <p className="mx-auto mt-1 max-w-xs text-sm pulso-text-soft">
            {group === 'Todos'
              ? 'Sé el primero en saludar: cuenta qué entrenaste hoy aquí arriba.'
              : 'Sé el primero en publicar de este deporte aquí arriba.'}
          </p>
        </PulsoCard>
      ) : (
        <div className="space-y-2">
          {visiblePosts.map((p) => (
            <ActivityCard
              key={p.id} post={p} meId={profile.id} workouts={workouts} onOpenAuthor={openAuthor}
              pulso={pulsoMap ? (pulsoMap[p.id] ?? { count: 0, mine: false }) : null}
              pulsoPending={pulsoPending[p.id] === true}
              guest={guest} onNeedAccount={onNeedAccount} onTogglePulso={togglePulso}
            />
          ))}
        </div>
      )}
      {viewLoading && <p className="text-center text-sm pulso-text-soft">Abriendo perfil…</p>}
      {viewProfile && (
        <PublicProfile
          profile={viewProfile}
          posts={posts.filter((p) => p.profile_id === viewProfile.id)}
          workouts={workouts}
          title={viewProfile.id === profile.id ? 'Tu perfil · así te ven los demás' : undefined}
          onClose={() => setViewProfile(null)}
          gpsActive={gpsActive}
        />
      )}
    </div>
  )
}

// Fase 5 (D4): el `export default Community` muerto se borra —
// nadie lo importa (la sub-vista «Publicaciones» desapareció en
// Fase 2, D3) y su sección «Negocios locales» duplicaba
// Businesses.tsx. El CommunityFeed nombrado SE CONSERVA: es el
// feed de Inicio.
