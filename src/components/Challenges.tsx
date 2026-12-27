import { useCallback, useEffect, useRef, useState } from 'react'
import type { Business, Challenge, PersonalChallenge, Profile, Workout } from '../lib/types'
import { computeMedals, computeStreak, formatDate, todayLocalISO } from '../lib/utils'
import { isChallengeCompleted } from '../lib/challengePrizes'
import { createPersonalChallenge, deletePersonalChallenge, isNetworkError, listPersonalChallenges, newPersonalChallengeId } from '../lib/store'
import ChallengePrize from './ChallengePrize'
import { PulsoBtn, PulsoCard, SectionTitle } from './ui'

// Etapa 4 rediseño real: Retos en ambos temas (tokens) + crear reto
// personal privado (tabla personal_challenges, migración autorizada
// por Luis; se ejecuta aparte en Supabase). Los retos de
// admins/negocios y las reglas de medallas no cambian.

function isTimeoutError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /timeout/i.test(msg)
}

function friendlyError(e: unknown, action: 'guardar' | 'borrar' | 'cargar' = 'cargar'): string {
  const msg = e instanceof Error ? e.message : String(e)
  // Timeout ≠ sin conexión: la petición no se cancela y pudo llegar
  // al servidor, así que nunca se afirma que no pasó nada.
  if (isTimeoutError(e)) {
    if (action === 'guardar') return 'No se confirmó si se guardó; revisa tu lista antes de reintentar'
    if (action === 'borrar') return 'No se confirmó si se borró; revisa tu lista antes de reintentar'
    return 'La lista tardó demasiado en cargar. Revisa tu internet e inténtalo de nuevo.'
  }
  if (isNetworkError(e)) {
    if (action === 'guardar') return 'Sin conexión: no se guardó nada. Revisa tu internet e inténtalo de nuevo.'
    if (action === 'borrar') return 'Sin conexión: no se borró nada. Revisa tu internet e inténtalo de nuevo.'
    return 'Sin conexión: no se pudo cargar tu lista. Revisa tu internet e inténtalo de nuevo.'
  }
  if (/personal_challenges|relation|schema cache|does not exist|not find the table/i.test(msg)) {
    const what = action === 'borrar' ? 'no se borró nada' : action === 'guardar' ? 'no se guardó nada' : 'no se pudo cargar tu lista'
    return `La tabla de retos personales todavía no está lista en el servidor, así que ${what}. Inténtalo cuando la migración esté aplicada.`
  }
  return `No se pudo ${action}: ${msg}`
}

function addDays(dateISO: string, days: number): string {
  const d = new Date(dateISO + 'T12:00:00')
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function personalProgress(c: PersonalChallenge, workouts: Workout[]) {
  // Ventana del reto: desde start_date (fecha local al crear) por
  // `days` días, ambos inclusive. Los km salen de la fecha que ya
  // trae cada entrenamiento, tal cual está guardada; no se toca el
  // cálculo UTC de registro manual/coach/racha (pendiente aparte).
  const endDate = addDays(c.start_date, c.days - 1)
  const km = workouts
    .filter((w) => w.date >= c.start_date && w.date <= endDate)
    .reduce((s, w) => s + (w.distance_km || 0), 0)
  const today = todayLocalISO()
  const achieved = km >= c.target_km
  const expired = !achieved && today > endDate
  const daysLeft = Math.max(0, Math.round((new Date(endDate + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 86400000) + 1)
  return { km, endDate, achieved, expired, daysLeft }
}

export default function Challenges({ profile, workouts, challenges, businesses = [], guest = false, onNeedAccount }: {
  profile: Profile
  workouts: Workout[]
  challenges: Challenge[]
  businesses?: Business[]
  guest?: boolean
  onNeedAccount?: () => void
}) {
  const streak = computeStreak(workouts)
  const medals = computeMedals(workouts)
  const totalKm = workouts.reduce((s, w) => s + (w.distance_km || 0), 0)
  const [medalIdx, setMedalIdx] = useState(0)
  const touchX = useRef<number | null>(null)
  const medal = medals[Math.min(medalIdx, medals.length - 1)]
  const moveMedal = (delta: number) => setMedalIdx((i) => (i + delta + medals.length) % medals.length)

  const [personal, setPersonal] = useState<PersonalChallenge[]>([])
  const [loadingPersonal, setLoadingPersonal] = useState(!guest)
  const [personalError, setPersonalError] = useState('')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [targetKm, setTargetKm] = useState(20)
  const [days, setDays] = useState(7)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // Timeout al crear/borrar: resultado incierto hasta recargar la
  // lista. El intento de creación lleva un UUID de cliente que se
  // conserva en reintentos del mismo intento (aunque se cancele y
  // se reabra la hoja): si el insert original llegó tarde, el
  // reintento choca con ese id y recupera la fila, sin duplicar.
  // Un intento distinto (otra meta/plazo) genera otro UUID.
  const [uncertainCreate, setUncertainCreate] = useState(false)
  const pendingCreateRef = useRef<{ id: string; targetKm: number; days: number; startDate: string } | null>(null)
  const [uncertainDeleteId, setUncertainDeleteId] = useState<string | null>(null)

  const refreshPersonal = useCallback(async (): Promise<PersonalChallenge[] | null> => {
    try {
      const list = await listPersonalChallenges(profile.id)
      setPersonal(list)
      return list
    } catch {
      return null
    }
  }, [profile.id])

  const loadPersonal = useCallback(() => {
    if (guest) return
    setLoadingPersonal(true)
    setPersonalError('')
    listPersonalChallenges(profile.id)
      .then((list) => {
        setPersonal(list); setPersonalError('')
        // Recarga manual hecha: ya se puede reintentar el borrado.
        setUncertainDeleteId(null)
      })
      .catch((e: unknown) => setPersonalError(friendlyError(e)))
      .finally(() => setLoadingPersonal(false))
  }, [guest, profile.id])

  useEffect(() => {
    if (guest) return
    let alive = true
    listPersonalChallenges(profile.id)
      .then((list) => { if (alive) { setPersonal(list); setPersonalError('') } })
      .catch((e: unknown) => { if (alive) setPersonalError(friendlyError(e)) })
      .finally(() => { if (alive) setLoadingPersonal(false) })
    return () => { alive = false }
  }, [guest, profile.id])

  function openSheet() {
    if (guest) { onNeedAccount?.(); return }
    // Reabrir tras cancelar con un intento incierto: se restaura
    // ese intento (misma meta/plazo y mismo UUID), no uno nuevo.
    const pending = pendingCreateRef.current
    if (uncertainCreate && pending) {
      setTargetKm(pending.targetKm)
      setDays(pending.days)
    }
    setFormError(uncertainCreate ? 'No se confirmó si se guardó; revisa tu lista antes de reintentar' : '')
    setSheetOpen(true)
  }

  // Tras un timeout al crear, la lista recargada manda: si el reto
  // con el UUID del intento apareció, se cierra la hoja y se
  // muestra; si no apareció, se permite reintentar conservando el
  // mismo UUID, por si el insert original llega tarde.
  async function checkUncertainCreate(): Promise<void> {
    const attempt = pendingCreateRef.current
    const list = await refreshPersonal()
    if (!list) {
      setFormError('No se confirmó si se guardó; revisa tu lista antes de reintentar. Todavía no pudimos revisar la lista: toca «Revisar lista» cuando vuelva la conexión.')
      return
    }
    const appeared = attempt ? list.find((c) => c.id === attempt.id) : undefined
    setUncertainCreate(false)
    if (appeared) {
      pendingCreateRef.current = null
      setFormError('')
      setSheetOpen(false)
    } else {
      setFormError('No se confirmó si se guardó; revisa tu lista antes de reintentar. No apareció en tu lista, ya puedes reintentar.')
    }
  }

  async function savePersonal() {
    if (saving) return
    setSaving(true)
    setFormError('')
    try {
      if (uncertainCreate) {
        await checkUncertainCreate()
        return
      }
      // Mismo intento (misma meta/plazo) reutiliza su UUID; un
      // intento distinto genera otro.
      let attempt = pendingCreateRef.current
      if (!attempt || attempt.targetKm !== targetKm || attempt.days !== days) {
        attempt = { id: newPersonalChallengeId(), targetKm, days, startDate: todayLocalISO() }
        pendingCreateRef.current = attempt
      }
      const created = await createPersonalChallenge(profile.id, attempt.targetKm, attempt.days, attempt.id, attempt.startDate)
      pendingCreateRef.current = null
      setPersonal((list) => [created, ...list.filter((c) => c.id !== created.id)])
      setSheetOpen(false)
    } catch (e) {
      if (isTimeoutError(e)) {
        setUncertainCreate(true)
        setFormError('No se confirmó si se guardó; revisa tu lista antes de reintentar. Revisando tu lista…')
        await checkUncertainCreate()
      } else {
        // Sin guardado simulado: la hoja sigue abierta con el error.
        // El UUID del intento se conserva para el reintento.
        setFormError(friendlyError(e, 'guardar'))
      }
    } finally {
      setSaving(false)
    }
  }

  // Tras un timeout al borrar: si al recargar ya no está, se quita
  // la tarjeta sin error fantasma; si sigue, recién ahí reintentar.
  async function checkUncertainDelete(c: PersonalChallenge): Promise<void> {
    const list = await refreshPersonal()
    if (!list) {
      setPersonalError('No se confirmó si se borró; revisa tu lista antes de reintentar. Todavía no pudimos revisar la lista: toca «Revisar lista» en la tarjeta cuando vuelva la conexión.')
      return
    }
    setUncertainDeleteId(null)
    if (!list.some((x) => x.id === c.id)) {
      setConfirmDeleteId(null)
      setPersonalError('')
    } else {
      setPersonalError('No se confirmó si se borró; revisa tu lista antes de reintentar')
    }
  }

  async function removePersonal(c: PersonalChallenge) {
    if (deletingId) return
    setDeletingId(c.id)
    setPersonalError('')
    try {
      if (uncertainDeleteId === c.id) {
        await checkUncertainDelete(c)
        return
      }
      const deleted = await deletePersonalChallenge(c.id, profile.id)
      // Cero filas: ya no existe (el borrado con timeout sí llegó).
      // Se recarga la lista y se quita la tarjeta, sin error firme.
      if (!deleted) await refreshPersonal()
      setPersonal((list) => list.filter((x) => x.id !== c.id))
      setUncertainDeleteId(null)
      setConfirmDeleteId(null)
      setPersonalError('')
    } catch (e) {
      if (isTimeoutError(e)) {
        setUncertainDeleteId(c.id)
        setPersonalError('No se confirmó si se borró; revisa tu lista antes de reintentar. Revisando tu lista…')
        await checkUncertainDelete(c)
      } else {
        setPersonalError(friendlyError(e, 'borrar'))
      }
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-black text-base-content">Retos y logros</h2>
      {/* Hero de racha con tokens del tema (antes degradado claro
          fijo, imperfecto en oscuro): primario + su texto AA. */}
      <div className="rounded-3xl bg-primary p-4 text-primary-content shadow-md">
        <p className="text-sm font-bold">🔥 Racha actual</p>
        <p className="text-3xl font-black tabular-nums">{streak} {streak === 1 ? 'día seguido' : 'días seguidos'}</p>
        <p className="text-sm font-semibold">{workouts.length} {workouts.length === 1 ? 'entrenamiento' : 'entrenamientos'} · {totalKm.toFixed(1)} km</p>
      </div>

      <SectionTitle>Medallas</SectionTitle>
      <PulsoCard>
        <div
          className="flex items-center gap-2"
          onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
          onTouchEnd={(e) => {
            if (touchX.current === null) return
            const dx = e.changedTouches[0].clientX - touchX.current
            touchX.current = null
            if (Math.abs(dx) >= 40) moveMedal(dx < 0 ? 1 : -1)
          }}
        >
          <button
            type="button" aria-label="Medalla anterior" onClick={() => moveMedal(-1)}
            className="pulso-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-xl font-black text-primary-content shadow-md"
          >‹</button>
          <div className="min-w-0 flex-1 text-center" aria-live="polite">
            <div className={`pulso-medal-disc ${medal.earned ? '' : 'pulso-medal-disc-lock'}`}>
              {medal.earned ? 'PULSO' : 'Bloqueada'}
            </div>
            <p className="mt-2 text-base font-black text-base-content">{medal.label}</p>
            {medal.earned ? (
              <p className="text-sm font-black pulso-primary-text">¡Lograda!</p>
            ) : (
              <>
                <p className="text-sm pulso-text-soft">{medal.progressLabel}</p>
                <p className="text-sm font-black pulso-primary-text">{medal.missingLabel}</p>
              </>
            )}
            <div
              className="mx-auto mt-2 h-2.5 w-full max-w-[220px] overflow-hidden rounded-full bg-base-200"
              role="progressbar" aria-valuemin={0} aria-valuemax={medal.target}
              aria-valuenow={Math.round(medal.progress * 10) / 10} aria-label={`Avance: ${medal.progressLabel}`}
            >
              <div
                className="pulso-medal-bar h-full rounded-full bg-primary"
                style={{ width: `${Math.min(100, (medal.progress / medal.target) * 100)}%` }}
              />
            </div>
          </div>
          <button
            type="button" aria-label="Medalla siguiente" onClick={() => moveMedal(1)}
            className="pulso-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-xl font-black text-primary-content shadow-md"
          >›</button>
        </div>
        <div className="mt-3 flex justify-center gap-1">
          {medals.map((m, i) => (
            <button
              key={m.id} type="button" onClick={() => setMedalIdx(i)}
              aria-label={`Ver medalla: ${m.label}`} aria-current={i === medalIdx}
              className="flex h-11 w-11 items-center justify-center"
            >
              <span className={`h-2.5 w-2.5 rounded-full ${i === medalIdx ? 'bg-primary' : 'bg-base-300'}`} />
            </button>
          ))}
        </div>
      </PulsoCard>

      <div className="flex items-center justify-between gap-2">
        <SectionTitle>Mis retos personales</SectionTitle>
        {/* Una sola primaria en el vacío: la de la tarjeta. El botón
            de cabecera solo sale si ya hay retos (o cargando/error). */}
        {!guest && (loadingPersonal || personal.length > 0 || !!personalError) && (
          <PulsoBtn variant="coral" size="sm" className="min-h-11 px-4" onClick={openSheet}>+ Crear reto</PulsoBtn>
        )}
      </div>
      {guest ? (
        <PulsoCard>
          <div className="py-2 text-center">
            <p className="text-lg font-black text-base-content">Tu reto, contra ti</p>
            <p className="pulso-text-soft mx-auto mt-1 max-w-sm text-sm">Elige una meta de km y días; el avance suma tus entrenamientos reales. Necesitas cuenta para guardarlo.</p>
            <PulsoBtn variant="coral" className="mt-3 min-h-12 px-6" onClick={() => onNeedAccount?.()}>Crear mi cuenta gratis</PulsoBtn>
          </div>
        </PulsoCard>
      ) : loadingPersonal ? (
        <PulsoCard><p className="py-2 text-center text-sm font-semibold pulso-text-soft" role="status">Cargando tus retos…</p></PulsoCard>
      ) : (
        <>
          {personalError && (
            <div role="alert" className="alert alert-error rounded-3xl text-sm shadow-md">
              <span className="font-semibold">{personalError}</span>
              <PulsoBtn variant="ghost" size="sm" className="min-h-11" onClick={loadPersonal}>Reintentar</PulsoBtn>
            </div>
          )}
          {!personalError && personal.length === 0 && (
            <PulsoCard>
              <div className="py-2 text-center">
                <p className="text-lg font-black text-base-content">Sin reto personal todavía</p>
                <p className="pulso-text-soft mx-auto mt-1 max-w-sm text-sm">Elige una meta de km y días; el avance suma tus entrenamientos reales desde hoy. Solo tú lo ves.</p>
                <PulsoBtn variant="coral" className="mt-3 min-h-12 px-6" onClick={openSheet}>+ Crear reto</PulsoBtn>
              </div>
            </PulsoCard>
          )}
          <div className="space-y-2">
            {personal.map((c) => {
              const p = personalProgress(c, workouts)
              const pct = Math.min(100, Math.round((p.km / c.target_km) * 100))
              return (
                <PulsoCard key={c.id}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-lg font-black text-base-content">{Number(c.target_km)} km en {c.days} días</p>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-black ${p.achieved ? 'bg-primary text-primary-content' : 'bg-base-200 text-base-content'}`}>
                      {p.achieved ? '¡Logrado!' : p.expired ? 'Vencido' : `${p.daysLeft} ${p.daysLeft === 1 ? 'día' : 'días'} restantes`}
                    </span>
                  </div>
                  <p className="text-sm pulso-text-soft">{formatDate(c.start_date)} → {formatDate(p.endDate)} · Solo tú lo ves</p>
                  <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-base-200" role="progressbar" aria-valuemin={0} aria-valuemax={c.target_km} aria-valuenow={Math.round(p.km * 10) / 10} aria-label={`Avance: ${p.km.toFixed(1)} de ${Number(c.target_km)} km`}>
                    <div className="pulso-medal-bar h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="mt-1 text-sm font-semibold text-base-content">
                    {p.km.toFixed(1)}/{Number(c.target_km)} km · {pct}%
                    {!p.achieved && !p.expired && <span className="pulso-text-soft"> · Te faltan {Math.max(0, c.target_km - p.km).toFixed(1)} km</span>}
                    {p.expired && <span className="pulso-text-soft"> · Te faltaron {Math.max(0, c.target_km - p.km).toFixed(1)} km</span>}
                  </p>
                  {confirmDeleteId === c.id ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-base-content">¿Borrar este reto?</span>
                      <PulsoBtn variant="ghost" size="sm" className="min-h-11 font-black text-error" disabled={deletingId === c.id} onClick={() => void removePersonal(c)}>
                        {deletingId === c.id
                          ? (uncertainDeleteId === c.id ? 'Revisando…' : 'Borrando…')
                          : uncertainDeleteId === c.id ? 'Revisar lista' : 'Sí, borrar'}
                      </PulsoBtn>
                      <PulsoBtn variant="ghost" size="sm" className="min-h-11" disabled={deletingId === c.id} onClick={() => setConfirmDeleteId(null)}>No</PulsoBtn>
                    </div>
                  ) : (
                    <PulsoBtn variant="ghost" size="sm" className="mt-1 min-h-11 text-error" onClick={() => setConfirmDeleteId(c.id)}>Borrar reto</PulsoBtn>
                  )}
                </PulsoCard>
              )
            })}
          </div>
        </>
      )}

      <SectionTitle>Retos activos</SectionTitle>
      {challenges.length === 0 ? (
        <PulsoCard>
          <div className="py-2 text-center">
            <p className="text-lg font-black text-base-content">No hay retos activos todavía</p>
            <p className="pulso-text-soft mx-auto mt-1 max-w-sm text-sm">Cuando haya retos de la comunidad o de negocios saldrán aquí. Mientras, tu reto personal va arriba, contra ti.</p>
          </div>
        </PulsoCard>
      ) : (
        <div className="space-y-2">
          {challenges.map((c) => {
            const progress = Math.min(workouts.length, c.target_count)
            const pct = Math.round((progress / c.target_count) * 100)
            return (
              <PulsoCard key={c.id}>
                <p className="font-bold text-base-content">{c.title}</p>
                <p className="text-sm pulso-text-soft">{c.days} días · Meta: {c.target_count} entrenamientos</p>
                <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-base-200" role="progressbar" aria-valuemin={0} aria-valuemax={c.target_count} aria-valuenow={progress} aria-label={`Avance: ${progress} de ${c.target_count}`}>
                  <div className="pulso-medal-bar h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1 text-sm pulso-text-soft">{progress}/{c.target_count} · {pct}%</p>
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
      <p className="text-center text-xs pulso-text-soft">Modo sin comparación: tus retos son contra ti, no contra otros.</p>

      {sheetOpen && (
        <div className="pulso-sheet-bottom fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl" role="dialog" aria-modal="true" aria-label="Crear reto personal">
          <div className="absolute inset-0 bg-night/70" onClick={() => { if (!saving) setSheetOpen(false) }} />
          <div className="pulso-distance-sheet absolute inset-x-0 bottom-0 rounded-t-3xl bg-base-100 p-5 shadow-2xl">
            <p className="text-xs font-bold uppercase tracking-wider pulso-text-soft">Reto personal</p>
            <h3 className="mt-1 text-xl font-black text-base-content">¿Cuántos km y en cuántos días?</h3>

            <p className="mt-4 text-sm font-bold text-base-content">Meta</p>
            <div className="my-2 flex items-center justify-between">
              <button type="button" aria-label="Menos kilómetros" disabled={targetKm <= 5 || saving || uncertainCreate}
                onClick={() => setTargetKm((v) => Math.max(5, v - 5))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40">−</button>
              <p className="text-4xl font-black tabular-nums text-base-content" aria-live="polite">{targetKm} km</p>
              <button type="button" aria-label="Más kilómetros" disabled={targetKm >= 100 || saving || uncertainCreate}
                onClick={() => setTargetKm((v) => Math.min(100, v + 5))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40">+</button>
            </div>

            <p className="mt-3 text-sm font-bold text-base-content">Plazo</p>
            <div className="my-2 flex items-center justify-between">
              <button type="button" aria-label="Menos días" disabled={days <= 3 || saving || uncertainCreate}
                onClick={() => setDays((v) => Math.max(3, v - 1))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40">−</button>
              <p className="text-4xl font-black tabular-nums text-base-content" aria-live="polite">{days} días</p>
              <button type="button" aria-label="Más días" disabled={days >= 30 || saving || uncertainCreate}
                onClick={() => setDays((v) => Math.min(30, v + 1))}
                className="pulso-press flex h-12 w-12 items-center justify-center rounded-full border-2 border-primary text-2xl font-black pulso-primary-text disabled:opacity-40">+</button>
            </div>

            <p className="mt-2 text-sm pulso-text-soft">Empieza hoy y suma los km de tus entrenamientos. Solo tú lo ves.</p>
            {formError && <p role="alert" className="alert alert-error mt-3 rounded-2xl text-sm shadow-md"><span className="font-semibold">{formError}</span></p>}
            <PulsoBtn variant="coral" className="mt-3 min-h-12 w-full" disabled={saving} onClick={() => void savePersonal()}>
              {saving ? (uncertainCreate ? 'Revisando…' : 'Guardando…') : uncertainCreate ? 'Revisar lista' : 'Crear reto'}
            </PulsoBtn>
            <PulsoBtn variant="ghost" className="mt-2 min-h-11 w-full" disabled={saving} onClick={() => setSheetOpen(false)}>Cancelar</PulsoBtn>
          </div>
        </div>
      )}
    </div>
  )
}
