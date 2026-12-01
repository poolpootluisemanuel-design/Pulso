import { useState } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { parseRoutePost } from '../lib/routeShare'
import { Avatar, PulsoBtn, PulsoCard, Empty, Tag } from './ui'
import WorkoutPostCard from './WorkoutPostCard'
import MapBottomSheet, { type SheetState } from './MapBottomSheet'

/** Perfil público de un usuario, tal como lo ven los demás.
 *  Solo muestra datos públicos (foto, nombre, zona, bio, deportes con
 *  nivel, disponibilidad, info de coach y sus publicaciones). NUNCA
 *  muestra el correo ni botones de editar: los datos vienen de la
 *  vista `profiles_public`, sin correo. Se usa igual para ver el
 *  perfil de otra persona desde Comunidad y Buscar, y para la vista
 *  previa "Ver como me ven" del propio perfil.
 *
 *  Fase 2: el contenedor pasa a BottomSheet (MapBottomSheet, spec
 *  §3.3.4) en vez de modal centrado, para que el gesto de cerrar sea
 *  el mismo que en el resto de la app. La hoja flota encima del
 *  muelle de música (pulso-sheet-bottom, como Tutorial): la
 *  navegación y la mini-barra quedan visibles y sin tapar. El
 *  contenido interior no se rediseña (spec §7), solo se alinean sus
 *  clases a los tokens del tema. Posición en el orden de atrás
 *  (spec §3.4): hoja abierta — se cierra con atrás antes de volver
 *  a la lista (slot `close-search-profile`, patrón ref existente).
 *
 *  El estado de la hoja se controla aquí: los `max-h-[42%]/[85%]`
 *  internos de MapBottomSheet son porcentajes de un contenedor de
 *  altura no definida y no resuelven solos, así que el contenido
 *  lleva su propio tope en vh por estado (media 34vh, expandida
 *  62vh) y su propio scroll, para que la hoja nunca tape el
 *  encabezado ni crezca sin límite con muchos posts. */
export default function PublicProfile({ profile, posts, workouts, title, onClose, gpsActive = false }: {
  profile: Profile
  posts: Post[]
  /** Entrenamientos propios (si es el perfil propio): para dibujar la
      ruta completa en vez de la polilínea reducida del post. */
  workouts?: Workout[]
  title?: string
  onClose: () => void
  /** Grabación GPS activa: la hoja sube 52 px más para no tapar la
      barrita «● Grabando…» (Fase 5, 6b). */
  gpsActive?: boolean
}) {
  // Si la foto no carga, se vuelve a la inicial (no se deja un hueco).
  const [imgFailed, setImgFailed] = useState(false)
  const [sheet, setSheet] = useState<SheetState>('medium')
  return (
    <div className={`${gpsActive ? 'pulso-sheet-bottom-gps' : 'pulso-sheet-bottom'} fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl`} role="dialog" aria-label={title || `Perfil de ${profile.name}`}>
      {/* Fondo: cubre hasta encima del muelle de música; la navegación
          y la mini-barra quedan fuera y visibles. Tocar fuera cierra. */}
      <div className="absolute inset-0 bg-night/70" onClick={onClose} />
      <MapBottomSheet
        title={title || `Perfil de ${profile.name}`}
        count={posts.length}
        collapsedTitle={title || `Perfil de ${profile.name}`}
        sheetClassName="bg-base-100"
        state={sheet}
        onStateChange={setSheet}
        header={(
          <div className="flex items-center justify-between gap-2">
            <h3 className="min-w-0 truncate text-lg font-bold text-base-content">{title || `Perfil de ${profile.name}`}</h3>
            <PulsoBtn variant="ghost" size="sm" onClick={onClose}>✕ Cerrar</PulsoBtn>
          </div>
        )}
      >
        <div className={sheet === 'expanded' ? 'max-h-[62vh] overflow-y-auto pr-1' : 'max-h-[34vh] overflow-y-auto pr-1'}>
          <PulsoCard>
            <div className="flex items-center gap-3">
              {profile.photo_url && !imgFailed ? (
                <img src={profile.photo_url} alt={`Foto de ${profile.name}`} className="h-14 w-14 shrink-0 rounded-full object-cover" onError={() => setImgFailed(true)} />
              ) : (
                <Avatar name={profile.name} size={56} />
              )}
              <div className="min-w-0">
                <p className="text-lg font-bold text-base-content">{profile.name}{profile.beginner ? ' · 🌱 Principiante' : ''}</p>
                <p className="text-sm text-base-content/70">{profile.zone}</p>
                {profile.bio && <p className="mt-1 text-sm text-base-content">{profile.bio}</p>}
              </div>
            </div>
            {profile.sports.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1">
                {profile.sports.map((s) => <Tag key={s.sport}>{s.sport} · {s.level}</Tag>)}
              </div>
            )}
            {profile.availability.length > 0 && (
              <p className="mt-2 text-xs text-base-content/60">Disponible: {profile.availability.join(', ')}</p>
            )}
            {profile.is_coach && (
              <p className="mt-2 rounded-xl bg-base-200 p-2 text-sm font-semibold text-base-content">
                🏅 Coach{profile.coach_specialty ? ` · ${profile.coach_specialty}` : ''}
                {profile.coach_experience ? ` · ${profile.coach_experience}` : ''}
              </p>
            )}
          </PulsoCard>

          <h4 className="mb-2 mt-4 text-base font-bold text-base-content">Sus publicaciones ({posts.length})</h4>
          {posts.length === 0 ? (
            <Empty text={`${profile.name} aún no ha publicado nada en Comunidad.`} />
          ) : (
            <div className="space-y-2">
              {posts.map((p) => {
                const route = parseRoutePost(p.text)
                return (
                  <PulsoCard key={p.id}>
                    <p className="text-sm text-base-content/70">{new Date(p.created_at).toLocaleString('es-MX')}</p>
                    {route ? (
                      <WorkoutPostCard
                        sport={route.sport}
                        distanceKm={route.distanceKm}
                        durationMin={route.durationMin}
                        steps={route.steps}
                        route={workouts?.find((w) => w.id === route.workoutId)?.route ?? route.route}
                        note={route.note || undefined}
                      />
                    ) : (
                      <p className="mt-1 text-base-content">{p.text}</p>
                    )}
                  </PulsoCard>
                )
              })}
            </div>
          )}
        </div>
      </MapBottomSheet>
    </div>
  )
}
