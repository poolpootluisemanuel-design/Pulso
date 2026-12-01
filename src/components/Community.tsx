import { useEffect, useState, type MutableRefObject } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { createPost, getProfile } from '../lib/store'
import { Avatar, ChipToggle, PulsoBtn, PulsoCard, Empty, inputCls } from './ui'
import PublicProfile from './PublicProfile'
import ActivityCard from './ActivityCard'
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
            <p className="text-center text-xs font-semibold text-base-content/70">
              Para publicar, crea tu cuenta gratis.
            </p>
          )}
        </form>
      </PulsoCard>

      {/* Grupos por deporte: píldoras horizontales con scroll. */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {['Todos', ...GROUP_SPORTS.map((g) => g.label)].map((g) => (
          <ChipToggle key={g} selected={group === g} onClick={() => setGroup(g)} className="shrink-0">
            {g}
          </ChipToggle>
        ))}
      </div>

      {visiblePosts.length === 0 ? <Empty text={group === 'Todos' ? 'Aún no hay publicaciones. Sé el primero en saludar.' : `Aún no hay publicaciones en ${group}. Sé el primero en publicar de este deporte.`} /> : (
        <div className="space-y-2">
          {visiblePosts.map((p) => (
            <ActivityCard key={p.id} post={p} meId={profile.id} workouts={workouts} onOpenAuthor={openAuthor} />
          ))}
        </div>
      )}
      {viewLoading && <p className="text-center text-sm text-base-content/60">Abriendo perfil…</p>}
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
