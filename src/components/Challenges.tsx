import type { Business, Challenge, Workout } from '../lib/types'
import { computeMedals, computeStreak } from '../lib/utils'
import { isChallengeCompleted } from '../lib/challengePrizes'
import ChallengePrize from './ChallengePrize'
import { PulsoCard, Empty, SectionTitle } from './ui'

export default function Challenges({ workouts, challenges, businesses = [] }: { workouts: Workout[]; challenges: Challenge[]; businesses?: Business[] }) {
  const streak = computeStreak(workouts)
  const medals = computeMedals(workouts)
  const totalKm = workouts.reduce((s, w) => s + (w.distance_km || 0), 0)

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">Retos y logros</h2>
      {/* Racha: hero con gradiente rosa→lila claro y texto oscuro a
          opacidad completa (spec §4.9, enmienda 2026-12-01): el
          gradiente anterior (lila #B07CC6) con opacity-80 dejaba el
          texto pequeño en 2,90:1; ahora mínimo 6,42:1 en todo el
          gradiente (6,42 rosa / 6,98 lila, medido). */}
      <div className="rounded-3xl bg-gradient-to-r from-pulso to-[#D9B8E6] p-4 text-night shadow-md">
        <p className="text-sm">🔥 Racha actual</p>
        <p className="text-3xl font-black">{streak} {streak === 1 ? 'día' : 'días'} seguidos</p>
        <p className="text-sm">{workouts.length} entrenamientos · {totalKm.toFixed(1)} km</p>
      </div>

      <SectionTitle>Medallas</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {medals.map((m) => (
          <PulsoCard key={m.id} className={m.earned ? 'border-2 border-primary' : 'opacity-60'}>
            <p className="text-2xl">{m.earned ? '🏅' : '🔒'}</p>
            <p className="text-sm font-bold text-base-content">{m.label}</p>
            <p className="text-xs text-base-content/60">{m.earned ? '¡Lograda!' : 'Aún no'}</p>
          </PulsoCard>
        ))}
      </div>

      <SectionTitle>Retos activos</SectionTitle>
      {challenges.length === 0 ? <Empty text="No hay retos activos todavía." /> : (
        <div className="space-y-2">
          {challenges.map((c) => {
            const progress = Math.min(workouts.length, c.target_count)
            const pct = Math.round((progress / c.target_count) * 100)
            return (
              <PulsoCard key={c.id}>
                <p className="font-bold text-base-content">{c.title}</p>
                <p className="text-sm text-base-content/70">{c.days} días · Meta: {c.target_count} entrenamientos</p>
                <progress className="progress progress-primary mt-2 w-full" value={progress} max={c.target_count} />
                <p className="mt-1 text-sm text-base-content/70">{progress}/{c.target_count} · {pct}%</p>
                <ChallengePrize
                  challenge={c}
                  business={businesses.find((b) => b.id === c.business_id)}
                  completed={isChallengeCompleted(c, workouts)}
                />
              </PulsoCard>
            )
          })}
        </div>
      )}
      <p className="text-center text-xs text-base-content/60">Modo sin comparación: tus retos son contra ti, no contra otros.</p>
    </div>
  )
}
