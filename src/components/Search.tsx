import { useEffect, useMemo, useState, type MutableRefObject } from 'react'
import type { Post, Profile } from '../lib/types'
import { LEVELS, SPORTS, ZONES } from '../lib/types'
import { PulsoCard, Empty, Tag, Avatar, selectCls } from './ui'
import PublicProfile from './PublicProfile'

/** Lo que Search expone a App para el botón atrás (T3.1): si hay un
 *  perfil abierto y cómo cerrarlo sin desmontar Search (los filtros
 *  de búsqueda se conservan). */
export interface SearchBackHandle {
  /** Perfil abierto en el visor. */
  hasSubview: boolean
  /** Cierra el perfil; Luis se queda en Buscar. */
  closeSubview: () => void
}

export default function Search({ profiles, meId, posts, backButtonRef, gpsActive = false }: { profiles: Profile[]; meId: string; posts: Post[]; backButtonRef?: MutableRefObject<SearchBackHandle | null>; /** Grabación GPS activa: la hoja PublicProfile sube 52 px (Fase 5, 6b). */ gpsActive?: boolean }) {
  const [sport, setSport] = useState('')
  const [level, setLevel] = useState('')
  const [zone, setZone] = useState('')
  const [day, setDay] = useState('')
  // Perfil que se está consultando: el mismo visor de solo lectura
  // que usa Comunidad (PublicProfile). Los datos ya están aquí
  // (listProfiles lee profiles_public, sin correo), no hace falta
  // otra consulta. Se cierra con ✕ Cerrar o tocando fuera.
  const [viewProfile, setViewProfile] = useState<Profile | null>(null)
  // Botón atrás (T3.1): avisar a App si hay perfil abierto y
  // exponer cómo cerrarlo sin desmontar (filtros intactos).
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: viewProfile !== null,
      closeSubview: () => setViewProfile(null),
    }
    return () => { backButtonRef.current = null }
  }, [viewProfile, backButtonRef])

  const results = useMemo(() => {
    return profiles.filter((p) => {
      if (p.id === meId) return false
      if (sport && !p.sports.some((s) => s.sport === sport)) return false
      if (level && !p.sports.some((s) => s.level === level)) return false
      if (zone && p.zone !== zone) return false
      if (day && !p.availability.includes(day)) return false
      return true
    })
  }, [profiles, meId, sport, level, zone, day])

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">Buscar compañero</h2>
      <PulsoCard>
        <div className="grid grid-cols-2 gap-2">
          <select className={selectCls} value={sport} onChange={(e) => setSport(e.target.value)}>
            <option value="">Deporte</option>
            {SPORTS.map((s) => <option key={s}>{s}</option>)}
          </select>
          <select className={selectCls} value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">Nivel</option>
            {LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <select className={selectCls} value={zone} onChange={(e) => setZone(e.target.value)}>
            <option value="">Zona</option>
            {ZONES.map((z) => <option key={z}>{z}</option>)}
          </select>
          <select className={selectCls} value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">Día</option>
            {['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'].map((d) => <option key={d}>{d}</option>)}
          </select>
        </div>
        {(sport || level || zone || day) && (
          <button className="mt-2 inline-flex min-h-11 items-center text-sm pulso-text-soft underline" onClick={() => { setSport(''); setLevel(''); setZone(''); setDay('') }}>
            Limpiar filtros
          </button>
        )}
      </PulsoCard>

      {results.length === 0 ? <Empty text="Nadie coincide con esos filtros todavía. Prueba quitar un filtro o invita a alguien a crear su cuenta." /> : (
        <div className="space-y-2">
          {results.map((p) => (
            <PulsoCard key={p.id}>
              <button
                type="button"
                className="flex w-full items-center gap-3 text-left"
                onClick={() => setViewProfile(p)}
                title={`Ver perfil de ${p.name}`}
              >
                <Avatar name={p.name} size={48} />
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-base-content">{p.name}{p.beginner ? ' · 🌱 Principiante' : ''}</p>
                  <p className="truncate text-sm pulso-text-soft">{p.zone}{p.bio ? ` · ${p.bio}` : ''}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {p.sports.map((s) => <Tag key={s.sport}>{s.sport} · {s.level}</Tag>)}
                  </div>
                  {p.availability.length > 0 && <p className="mt-1 text-xs pulso-text-soft">Disponible: {p.availability.join(', ')}</p>}
                </div>
                <span className="shrink-0 text-lg text-base-content/40">›</span>
              </button>
            </PulsoCard>
          ))}
        </div>
      )}
      {viewProfile && (
        <PublicProfile
          profile={viewProfile}
          posts={posts.filter((post) => post.profile_id === viewProfile.id)}
          onClose={() => setViewProfile(null)}
          gpsActive={gpsActive}
        />
      )}
    </div>
  )
}
