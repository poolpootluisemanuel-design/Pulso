// Premios de negocios locales en los retos de PULSO.
// Solo quedan las funciones de progreso que usa Challenges.tsx
// (challengeProgress / isChallengeCompleted). La resolución del
// premio (getChallengePrize y compañía) se borró: nada la usaba.
//
// Para que funcione hay que correr antes
// supabase/migration_challenge_prizes.sql en Supabase. Si la migración
// aún no se corrió, las columnas no existen y los campos llegan como
// undefined.
// En modo local, los retos del seed no traen premio: también null.
import type { Challenge, Workout } from './types'

/** Fila de challenges con los campos de premio de la migración.
 *  Van como opcionales en Challenge (types.ts) cuando se haga el
 *  cableado; mientras tanto se leen con este tipo extendido para no
 *  tocar types.ts. */
export type ChallengeRow = Challenge & {
  prize_text?: string | null
  business_id?: string | null
}

// ---------- Progreso / reto completado ----------

/** Progreso de un reto con la MISMA regla que muestra Challenges.tsx:
 *  entrenamientos totales del usuario contra target_count. Ojo: esa
 *  vista no filtra por la ventana del reto (start_date + days) ni usa
 *  target_km; aquí se replica tal cual para que el premio se gane
 *  justo cuando la barra llega al 100%. */
export function challengeProgress(challenge: Challenge, workouts: Workout[]): {
  done: number
  total: number
  pct: number
  completed: boolean
} {
  const done = Math.min(workouts.length, challenge.target_count)
  const pct = challenge.target_count > 0 ? Math.round((done / challenge.target_count) * 100) : 0
  return { done, total: challenge.target_count, pct, completed: done >= challenge.target_count }
}

/** ¿El usuario ya completó este reto? (versión síncrona, para usar
 *  en Challenges.tsx con los workouts que ya tiene cargados). */
export function isChallengeCompleted(challenge: Challenge, workouts: Workout[]): boolean {
  return challengeProgress(challenge, workouts).completed
}
