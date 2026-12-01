// Negocios locales: coaches, gyms, canchas y clases destacadas.
// Vista propia dentro del menú Más (antes solo salía un resumen
// dentro de Comunidad).
import type { Business } from '../lib/types'
import { PulsoCard, Empty } from './ui'

export default function Businesses({ businesses }: { businesses: Business[] }) {
  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">Negocios</h2>
      <p className="text-sm text-base-content/60">
        Coaches, gyms y canchas de Isla Mujeres, Cancún y la Riviera Maya.
      </p>
      {businesses.length === 0 ? (
        <Empty text="Aún no hay negocios registrados. ¿Tienes un gym, una cancha o das clases? Pronto podrás registrarte aquí." />
      ) : (
        <div className="space-y-2">
          {businesses.map((b) => (
            <PulsoCard key={b.id}>
              <p className="text-lg font-bold text-base-content">{b.name}</p>
              <p className="text-sm text-base-content/70">{b.kind} · {b.zone}</p>
              <p className="mt-1 text-sm text-base-content">{b.description}</p>
              {b.phone && (
                <a href={`tel:${b.phone.replace(/\s/g, '')}`} className="pulso-press btn btn-ghost btn-sm mt-2 rounded-full font-bold text-base-content">
                  📞 {b.phone}
                </a>
              )}
            </PulsoCard>
          ))}
        </div>
      )}
    </div>
  )
}
