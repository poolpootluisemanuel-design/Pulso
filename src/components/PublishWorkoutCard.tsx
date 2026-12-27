// Tarjeta al terminar de grabar con GPS: el recorrido con su mapa,
// sus números, un texto opcional y la pregunta de compartir. Con
// «Sí, compartir» se crea la publicación en Comunidad PULSO; con
// «Solo para mí» no se crea post y el entrenamiento queda guardado
// solo para el dueño (se ve en su historial). Al compartir, el
// trazo se recorta 100 m en cada extremo y la publicación muestra
// nombre visible y fecha/hora (auditor N1, SHARE_PRIVACY_TEXT_RECORDED).
import { useState } from 'react'
import type { Workout } from '../lib/types'
import { SHARE_PRIVACY_TEXT_RECORDED } from '../lib/routeShare'
import { PulsoBtn, PulsoCard, inputCls } from './ui'
import WorkoutPostCard from './WorkoutPostCard'

export type PublishVisibility = 'comunidad' | 'solo'

export default function PublishWorkoutCard({ workout, onPublish, onClose }: {
  workout: Workout
  onPublish: (note: string, visibility: PublishVisibility) => void
  onClose: () => void
}) {
  const [note, setNote] = useState('')
  const [showDetail, setShowDetail] = useState(false)
  return (
    <PulsoCard>
      <p className="text-lg font-black text-base-content">Tu recorrido</p>
      <WorkoutPostCard
        sport={workout.sport}
        distanceKm={workout.distance_km}
        durationMin={workout.duration_min}
        steps={workout.steps}
        route={workout.route}
      />
      <textarea
        className={`${inputCls} mt-3 resize-none`}
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="¿Cómo te fue? (opcional)"
      />
      <div className="mt-3 rounded-box bg-base-200 p-3">
        <p className="font-bold text-base-content">¿Compartes la ruta que acabas de hacer?</p>
        <p className="pulso-text-soft mt-1 text-sm">
          Se comparte tu ruta recortada, distancia, deporte, duración y pasos, con tu nombre y la fecha.
        </p>
        <button type="button" className="min-h-[44px] text-sm font-bold text-primary underline" aria-expanded={showDetail} onClick={() => setShowDetail((v) => !v)}>
          {showDetail ? 'Ver menos' : 'Ver qué se comparte'}
        </button>
        {showDetail && <p className="pulso-text-soft text-sm">{SHARE_PRIVACY_TEXT_RECORDED}</p>}
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn flex-1" onClick={() => onPublish(note, 'solo')}>
            Solo para mí
          </button>
          <PulsoBtn variant="coral" className="flex-1" onClick={() => onPublish(note, 'comunidad')}>
            Sí, compartir
          </PulsoBtn>
        </div>
      </div>
      <button type="button" className="pulso-text-soft mt-1 min-h-[44px] w-full text-sm font-bold underline" onClick={onClose}>
        Ahora no
      </button>
    </PulsoCard>
  )
}
