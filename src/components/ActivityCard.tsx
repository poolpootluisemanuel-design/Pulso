// ActivityCard (nuevo, Fase 2, spec §3.3.5): la tarjeta del feed.
// Avatar + nombre + fecha; RouteMini con la ruta dibujada (vía
// WorkoutPostCard); stats en 3 columnas; nota; fila de acciones:
// «¡Pulso!» + 💬 comentarios + compartir. Es la misma tarjeta en
// el feed de Inicio y en Publicaciones — la misma en los dos sitios.
//
// «¡Pulso!» se DIBUJA DESHABILITADO y SIN CONTADOR hasta que exista
// el campo en Supabase (spec §7): no responde al toque, no suma en
// estado local, no se simula una persistencia que no existe. 💬
// tampoco tiene backend todavía (no hay sistema de comentarios), así
// que se dibuja deshabilitado con su motivo en el título: ni en
// invitado ni con cuenta promete algo que no existe. Compartir es
// acción local del dispositivo (Web Share o portapapeles) y es libre
// en invitado, no necesita cuenta.
import { useState } from 'react'
import type { Post, Workout } from '../lib/types'
import { parseRoutePost } from '../lib/routeShare'
import { Avatar, PulsoCard } from './ui'
import WorkoutPostCard from './WorkoutPostCard'

export default function ActivityCard({ post, meId, workouts, onOpenAuthor }: {
  post: Post
  meId: string
  /** Entrenamientos propios: para dibujar la ruta completa en vez de
      la polilínea reducida del post (RLS no deja leer la ruta de otro). */
  workouts: Workout[]
  onOpenAuthor: (p: Post) => void
}) {
  const route = parseRoutePost(post.text)
  const [shared, setShared] = useState(false)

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
        className="flex items-center gap-2 text-left"
        onClick={() => onOpenAuthor(post)}
        title="Ver perfil de esta persona"
      >
        <Avatar name={post.author_name} size={36} />
        <span>
          <span className="font-bold text-base-content">{post.author_name}</span>
          {post.profile_id === meId && <span className="ml-1 text-xs font-semibold text-base-content/70">(tú)</span>}
          <span className="block text-sm text-base-content/70">{new Date(post.created_at).toLocaleString('es-MX')}</span>
        </span>
      </button>
      {route ? (
        <WorkoutPostCard
          sport={route.sport}
          distanceKm={route.distanceKm}
          durationMin={route.durationMin}
          steps={route.steps}
          // La ruta completa propia si está en este teléfono; si no,
          // la polilínea reducida que trae el propio post.
          route={workouts.find((w) => w.id === route.workoutId)?.route ?? route.route}
          note={route.note || undefined}
        />
      ) : (
        <p className="mt-1 text-base-content">{post.text}</p>
      )}
      <div className="mt-3 flex items-center gap-2 border-t border-base-300 pt-3">
        <button
          type="button"
          disabled
          aria-disabled="true"
          title="«¡Pulso!» llega cuando exista su contador en la base de datos"
          className="btn btn-sm rounded-full border border-primary/30 bg-primary/15 font-bold text-base-content disabled:opacity-50"
        >
          ⚡ ¡Pulso!
        </button>
        <button
          type="button"
          disabled
          aria-disabled="true"
          title="Los comentarios aún no están disponibles"
          className="btn btn-ghost btn-sm rounded-full disabled:opacity-50"
        >
          💬
        </button>
        <button
          type="button"
          onClick={() => void share()}
          title="Compartir esta actividad"
          className="btn btn-ghost btn-sm rounded-full"
        >
          ↗ {shared ? '¡Copiado!' : 'Compartir'}
        </button>
      </div>
    </PulsoCard>
  )
}
