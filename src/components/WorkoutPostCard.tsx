// Cuerpo de una publicación de recorrido: mapa dibujado + números +
// nota. La usa el feed de Comunidad, el perfil público y (sin nota) el
// detalle del historial. El encabezado de autor lo pone quien la usa.
import { paceMinKm } from '../lib/utils'
import { penalizedKmOf } from '../lib/gpsTrack'
import RouteMini from './RouteMini'

export default function WorkoutPostCard({ sport, distanceKm, durationMin, steps, route, note }: {
  sport: string
  distanceKm?: number
  durationMin: number
  steps?: number
  route?: { lat: number; lng: number; penalized?: boolean }[]
  note?: string
}) {
  // Ritmo con la unidad chica al lado (como en GpsTracker): antes la
  // unidad se partía a otra línea y parecía otro número.
  const paceStr = paceMinKm(distanceKm ?? 0, durationMin)
  const paceValue = paceStr === '—' ? '—' : paceStr.replace(' min/km', '')
  const speedValue = distanceKm && durationMin > 0 ? (distanceKm / (durationMin / 60)).toFixed(1) : '0'
  const penalizedKm = route ? penalizedKmOf(route) : 0
  return (
    <div className="mt-1 space-y-2">
      {route && route.length >= 2 && <RouteMini route={route} h={150} />}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-base-200 p-2">
          <p className="whitespace-nowrap text-lg font-black tabular-nums text-base-content">
            {distanceKm != null ? distanceKm : '—'} <span className="text-xs font-bold pulso-text-soft">km</span>
          </p>
          <p className="text-xs pulso-text-soft">Distancia</p>
        </div>
        <div className="rounded-xl bg-base-200 p-2">
          <p className="whitespace-nowrap text-lg font-black tabular-nums text-base-content">
            {durationMin} <span className="text-xs font-bold pulso-text-soft">min</span>
          </p>
          <p className="text-xs pulso-text-soft">Tiempo</p>
        </div>
        <div className="rounded-xl bg-base-200 p-2">
          <p className="whitespace-nowrap text-lg font-black text-base-content">
            {sport === 'Ciclismo' ? (
              <>{speedValue} <span className="text-xs font-bold pulso-text-soft">km/h</span></>
            ) : paceValue === '—' ? '—' : (
              <>{paceValue} <span className="text-xs font-bold pulso-text-soft">min/km</span></>
            )}
          </p>
          <p className="text-xs pulso-text-soft">{sport === 'Ciclismo' ? 'Velocidad' : 'Ritmo'}</p>
        </div>
      </div>
      {penalizedKm > 0.005 ? (
        <p className="text-center">
          <span className="inline-block rounded-full bg-[#2563EB] px-3 py-1 text-sm font-bold text-white">
            {penalizedKm.toFixed(2)} km penalizados en azul (no suman)
          </span>
        </p>
      ) : null}
      {steps ? <p className="text-center text-sm pulso-text-soft">👣 {steps.toLocaleString('es-MX')} pasos</p> : null}
      {note && <p className="text-base-content">{note}</p>}
    </div>
  )
}
