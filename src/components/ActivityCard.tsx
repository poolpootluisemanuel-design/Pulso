// ActivityCard: la tarjeta del feed (misma en Inicio y en
// Comunidad). Avatar + nombre + fecha; ruta (WorkoutPostCard);
// acciones: «¡Pulso!» real con contador (etapa 5, tabla
// post_pulsos) y compartir. Los comentarios no tienen backend:
// no se dibuja un botón muerto que prometa algo que no existe.
// Compartir es acción local del dispositivo y es libre en
// invitado; dar ¡Pulso! pide cuenta.
import { useEffect, useRef, useState } from 'react'
import type { Post, Workout } from '../lib/types'
import { parseRoutePost } from '../lib/routeShare'
import { Avatar, PulsoCard } from './ui'
import WorkoutPostCard from './WorkoutPostCard'
import { haptic } from '../lib/haptics'

export interface PulsoInfo {
  count: number
  mine: boolean
}

export default function ActivityCard({ post, meId, workouts, onOpenAuthor, pulso, pulsoPending = false, guest = false, onNeedAccount, onTogglePulso }: {
  post: Post
  meId: string
  workouts: Workout[]
  onOpenAuthor: (p: Post) => void
  pulso: PulsoInfo | null
  pulsoPending?: boolean
  guest?: boolean
  onNeedAccount?: () => void
  onTogglePulso?: (p: Post) => Promise<boolean>
}) {
  const route = parseRoutePost(post.text)
  const [shared, setShared] = useState(false)
  const [err, setErr] = useState('')
  const [cheer, setCheer] = useState(false)
  const cheerTimer = useRef<number | null>(null)
  const own = post.profile_id === meId && !guest

  useEffect(() => () => {
    if (cheerTimer.current) window.clearTimeout(cheerTimer.current)
  }, [])

  function stopCheer() {
    if (cheerTimer.current) window.clearTimeout(cheerTimer.current)
    cheerTimer.current = null
    setCheer(false)
  }

  async function togglePulso() {
    if (pulsoPending || !pulso) return
    if (guest) { onNeedAccount?.(); return }
    if (own || !onTogglePulso) return
    setErr('')
    const giving = !pulso.mine
    if (giving) haptic(18)
    if (giving && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setCheer(true)
      cheerTimer.current = window.setTimeout(stopCheer, 1400)
    }
    try {
      const nowGiven = await onTogglePulso(post)
      if (!nowGiven) stopCheer()
    } catch (e2) {
      stopCheer()
      setErr(e2 instanceof Error ? e2.message : 'No se pudo dar tu ¡Pulso!. Inténtalo otra vez.')
    }
  }

  async function share() {
    const text = route
      ? `${post.author_name} en PULSO: ${route.sport} · ${route.distanceKm ?? '—'} km en ${route.durationMin} min${route.note ? ` — ${route.note}` : ''}`
      : `${post.author_name} en PULSO: ${post.text}`
    try {
      if (navigator.share) {
        await navigator.share({ text })
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text)
        setShared(true)
        window.setTimeout(() => setShared(false), 2000)
      }
    } catch {
      // El usuario canceló el diálogo de compartir: no es error.
    }
  }

  return (
    <PulsoCard>
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 text-left"
        onClick={() => onOpenAuthor(post)}
        title="Ver perfil de esta persona"
      >
        <Avatar name={post.author_name} size={36} />
        <span className="min-w-0">
          <span className="font-bold text-base-content">{post.author_name}</span>
          {post.profile_id === meId && !guest && <span className="ml-1 text-xs font-semibold pulso-text-soft">(tú)</span>}
          <span className="block text-sm pulso-text-soft">{new Date(post.created_at).toLocaleString('es-MX')}</span>
        </span>
      </button>
      {route ? (
        <WorkoutPostCard
          sport={route.sport}
          distanceKm={route.distanceKm}
          durationMin={route.durationMin}
          steps={route.steps}
          route={workouts.find((w) => w.id === route.workoutId)?.route ?? route.route}
          note={route.note || undefined}
        />
      ) : (
        <p className="mt-1 text-base-content">{post.text}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-base-300 pt-3">
        <button
          type="button"
          disabled={own || pulsoPending || pulso === null}
          aria-pressed={pulso?.mine ?? false}
          aria-label={own
            ? pulso
              ? `Tu publicación tiene ${pulso.count} ¡Pulso!; no puedes darte ¡Pulso! a ti mismo`
              : 'Tu publicación; cargando los ¡Pulso! recibidos; no puedes darte ¡Pulso! a ti mismo'
            : pulso?.mine ? 'Quitar tu ¡Pulso!' : 'Dar ¡Pulso!'}
          title={own ? 'No puedes darte ¡Pulso! a ti mismo' : pulso?.mine ? 'Toca otra vez para quitarlo' : 'Dar ¡Pulso!'}
          onClick={() => void togglePulso()}
          className={`pulso-press btn btn-sm min-h-11 rounded-full font-bold disabled:opacity-100 ${
            pulso?.mine
              ? 'border-transparent bg-primary text-primary-content'
              : 'border border-primary bg-base-100 pulso-primary-text'
          }`}
        >
          <span aria-hidden="true">⚡</span> ¡Pulso!{pulso ? ` · ${pulso.count}` : ' · …'}
        </button>
        {own && <span className="text-xs font-semibold pulso-text-soft">Tu publicación</span>}
        <button
          type="button"
          onClick={() => void share()}
          title="Compartir esta actividad"
          className="pulso-press btn btn-ghost btn-sm min-h-11 rounded-full text-base-content"
        >
          ↗ {shared ? '¡Copiado!' : 'Compartir'}
        </button>
      </div>
      {err && <p role="alert" className="mt-2 text-sm font-semibold text-error">{err}</p>}
      {cheer && (
        <button
          type="button"
          onClick={stopCheer}
          aria-label="¡Pulso enviado! Toca para seguir"
          className="pulso-cheer fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3"
        >
          <span className="pulso-cheer-bolt" aria-hidden="true">⚡</span>
          <span className="text-3xl font-black">¡Pulso enviado!</span>
          <span className="pulso-cheer-sub text-sm font-semibold">Para {post.author_name} · toca para seguir</span>
        </button>
      )}
    </PulsoCard>
  )
}
