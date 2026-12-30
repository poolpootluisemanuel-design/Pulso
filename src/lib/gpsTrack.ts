// Máquina de estados del trazo GPS (1.0.41, tramo azul penalizado).
//
// Antes, un fix sobre el tope de velocidad del deporte o a >200 m del
// último punto aceptado se descartaba; con racha larga de descartes la
// grabación se congelaba (ruta y distancia quietas, tiempo corriendo).
// Ahora ese tramo se dibuja AZUL como penalización: la ruta y el punto
// siguen, el tiempo sigue, pero esos km no suman a la distancia oficial.
//
// Reglas:
// - Tramo normal (rosa): velocidad implícita dentro del tope del
//   deporte; suma distancia. Ruido <8-10 m y pausa automática por
//   estar parado se comportan como antes.
// - Sospechoso (sobre el tope con ≥30 m desde el ancla, o salto
//   >200 m): queda como candidato SIN dibujar. Si el siguiente fix
//   regresa cerca del ancla era un spike del GPS y se descarta sin
//   dejar línea; si el siguiente fix es consistente con el candidato,
//   la trayectoria rápida se confirma y ambos puntos entran azules.
// - Penalizado (azul): cada fix consistente se anexa azul y acumula
//   km penalizados aparte. Al volver dentro del tope en 2 fixes
//   seguidos, el segundo ya entra rosa y vuelve a sumar; el hueco
//   azul nunca se cuenta como distancia oficial.
// - Los fixes penalizados no alimentan la detección automática de
//   deporte (speedMs solo se reporta en fixes válidos).
//
// Módulo puro y sin dependencias para poder simular secuencias en
// scripts/test-gps-track.mjs sin montar React ni MapLibre.

export interface TrackPoint {
  lat: number
  lng: number
  /** true = este punto cierra un tramo penalizado (azul). Ausente en
   *  rutas viejas y en tramos válidos: se dibujan rosa. */
  penalized?: boolean
}

export interface FixResult {
  kind: 'valid' | 'penalized' | 'candidate' | 'noise'
  /** Puntos a anexar a la ruta (0, 1 o 2 al confirmar un candidato). */
  append: TrackPoint[]
  /** Km que suman a la distancia oficial con este fix. */
  validKm: number
  /** Km penalizados (azules) que se acumulan con este fix. */
  penalizedKm: number
  /** Posición a mostrar como «estás aquí» (sigue al GPS siempre,
   *  también durante un candidato; un spike se corrige al volver). */
  displayPos: TrackPoint
  /** true si la grabación está en tramo penalizado tras este fix. */
  penalizedActive: boolean
  /** true si este fix descartó un spike previo. */
  spikeDiscarded: boolean
  /** Velocidad implícita del fix válido (para detección automática);
   *  null en penalizados/candidatos/ruido. */
  speedMs: number | null
  /** Estado de pausa automática tras este fix. */
  autoPaused: boolean
}

/** Distancia haversine en km (misma fórmula que lib/utils). */
export function trackDistanceKm(a: TrackPoint, b: TrackPoint): number {
  const R = 6371
  const dLat = ((b.lat - a.lat) * Math.PI) / 180
  const dLng = ((b.lng - a.lng) * Math.PI) / 180
  const la1 = (a.lat * Math.PI) / 180
  const la2 = (b.lat * Math.PI) / 180
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** Tope de velocidad por deporte en m/s (9 / 21.6 / 54 km/h). */
export function maxSpeedMsFor(sport: string): number {
  return sport === 'Ciclismo' ? 15 : sport === 'Correr' ? 6 : 2.5
}

const JUMP_KM = 0.2 // salto no verificable: >200 m desde el ancla
const SUSPECT_MIN_KM = 0.03 // bajo 30 m el exceso puede ser deriva: esperar
const SPIKE_RETURN_KM = 0.03 // volver a ≤30 m del ancla = era spike
const CONSISTENT_MAX_MS = 55 // y a ≤198 km/h entre fixes: trayectoria real
const SLOW_FIXES_TO_EXIT = 2 // fixes seguidos dentro del tope para volver a rosa

interface Anchored {
  point: TrackPoint
  at: number
}

export class GpsTrackMachine {
  private anchor: Anchored | null = null
  private candidate: Anchored | null = null
  private penalized = false
  private slowStreak = 0
  private stillWindowStart = 0
  private stillWindowDistKm = 0
  private autoPausedState = false

  /** (Re)ancla la máquina en un punto ya presente en la ruta (inicio
   *  o reanudación). `penalized` restaura el estado si el último punto
   *  guardado era azul. */
  reset(from: TrackPoint, at: number, penalized = false): void {
    this.anchor = { point: { lat: from.lat, lng: from.lng, ...(penalized ? { penalized: true } : {}) }, at }
    this.candidate = null
    this.penalized = penalized
    this.slowStreak = 0
    this.stillWindowStart = at
    this.stillWindowDistKm = 0
    this.autoPausedState = false
  }

  /** Al terminar: si quedó un candidato sin confirmar, se anexa azul
   *  (la cola rápida no se pierde); sin candidato, no hace nada. */
  flushCandidate(): { append: TrackPoint[]; penalizedKm: number } {
    if (!this.candidate || !this.anchor) return { append: [], penalizedKm: 0 }
    const cand = this.candidate
    this.candidate = null
    const gapKm = trackDistanceKm(this.anchor.point, cand.point)
    const point: TrackPoint = { lat: cand.point.lat, lng: cand.point.lng, penalized: true }
    this.anchor = { point, at: cand.at }
    this.penalized = true
    return { append: [point], penalizedKm: gapKm }
  }

  get penalizedActive(): boolean {
    return this.penalized
  }

  get autoPaused(): boolean {
    return this.autoPausedState
  }

  private result(partial: Partial<FixResult> & Pick<FixResult, 'kind' | 'displayPos'>): FixResult {
    return {
      append: [],
      validKm: 0,
      penalizedKm: 0,
      penalizedActive: this.penalized,
      spikeDiscarded: false,
      speedMs: null,
      autoPaused: this.autoPausedState,
      ...partial,
    }
  }

  /** Procesa un fix. `maxSpeedMs` es el tope del deporte efectivo. */
  fix(next: TrackPoint, at: number, accuracy: number, maxSpeedMs: number): FixResult {
    if (!this.anchor) {
      this.reset(next, at)
      return this.result({ kind: 'valid', displayPos: next, append: [{ lat: next.lat, lng: next.lng }] })
    }
    let spikeDiscarded = false

    // ¿Había un candidato sospechoso esperando confirmación?
    if (this.candidate) {
      const cand = this.candidate
      const dAnchor = trackDistanceKm(this.anchor.point, next)
      if (dAnchor <= SPIKE_RETURN_KM) {
        // Regresó cerca del ancla: era un spike; se descarta sin
        // dejar línea y este fix se procesa normal.
        this.candidate = null
        spikeDiscarded = true
      } else {
        const dCand = trackDistanceKm(cand.point, next)
        const dtCand = Math.max(0.5, (at - cand.at) / 1000)
        // Consistencia por velocidad, sin tope absoluto de distancia:
        // con fixes escasos (hueco de señal) el siguiente puede venir
        // a >250 m y aun así ser trayectoria real; un tope fijo
        // volvía a congelar la ruta (compuerta tester/auditor).
        const consistent = (dCand * 1000) / dtCand <= CONSISTENT_MAX_MS
        if (!consistent) {
          // Ni regreso ni trayectoria consistente: el candidato se
          // reemplaza por este fix y se sigue esperando confirmación.
          this.candidate = { point: { lat: next.lat, lng: next.lng }, at }
          return this.result({ kind: 'candidate', displayPos: next })
        }
        // Trayectoria rápida confirmada: candidato y fix actual entran
        // azules; el tramo ancla→candidato es penalizado, no oficial.
        this.candidate = null
        const gapKm = trackDistanceKm(this.anchor.point, cand.point)
        const candPoint: TrackPoint = { lat: cand.point.lat, lng: cand.point.lng, penalized: true }
        this.penalized = true
        this.slowStreak = 0
        this.autoPausedState = false
        this.anchor = { point: candPoint, at: cand.at }
        const seg = this.penalizedSegment(next, at, accuracy, maxSpeedMs)
        return this.result({
          kind: 'penalized',
          displayPos: next,
          append: [candPoint, ...seg.append],
          validKm: seg.validKm,
          penalizedKm: gapKm + seg.penalizedKm,
        })
      }
    }

    const anchor = this.anchor
    const d = trackDistanceKm(anchor.point, next)
    const dtSec = Math.max(0.5, (at - anchor.at) / 1000)
    const speedMs = (d * 1000) / dtSec

    // Sospechoso: salto >200 m o velocidad sobre el tope con
    // desplazamiento real (≥30 m). Bajo 30 m puede ser deriva del GPS
    // caminando: se espera a que el tiempo desde el ancla aclare la
    // velocidad, como hacía el filtro anterior.
    if (d > JUMP_KM || (speedMs > maxSpeedMs && d >= SUSPECT_MIN_KM)) {
      this.candidate = { point: { lat: next.lat, lng: next.lng }, at }
      return this.result({ kind: 'candidate', displayPos: next, spikeDiscarded })
    }

    if (this.penalized) {
      const seg = this.penalizedSegment(next, at, accuracy, maxSpeedMs)
      return this.result({ ...seg, displayPos: next, spikeDiscarded })
    }

    // Tramo normal: ventana de parado, pausa automática y ruido,
    // igual que antes del tramo azul.
    if (at - this.stillWindowStart >= 30000) {
      const wasStill = this.stillWindowDistKm < 0.01
      this.stillWindowStart = at
      this.stillWindowDistKm = 0
      if (wasStill) this.autoPausedState = true
    }
    if (this.autoPausedState) {
      if (d < 0.015 || accuracy > 15) {
        return this.result({ kind: 'noise', displayPos: anchor.point, spikeDiscarded })
      }
      this.autoPausedState = false
      this.stillWindowStart = at
      this.stillWindowDistKm = 0
    } else {
      const minMoveKm = accuracy > 15 ? 0.01 : 0.008
      if (d < minMoveKm || speedMs > maxSpeedMs) {
        // Ruido o deriva rápida de pocos metros: el ancla no se mueve
        // y el movimiento real se acumula hasta aclararse.
        return this.result({ kind: 'noise', displayPos: anchor.point, spikeDiscarded })
      }
    }
    const point: TrackPoint = { lat: next.lat, lng: next.lng }
    this.anchor = { point, at }
    this.stillWindowDistKm += d
    return this.result({
      kind: 'valid',
      displayPos: next,
      append: [point],
      validKm: d,
      speedMs,
      spikeDiscarded,
    })
  }

  /** Segmento dentro del tramo penalizado (ancla ya azul). */
  private penalizedSegment(
    next: TrackPoint,
    at: number,
    accuracy: number,
    maxSpeedMs: number,
  ): Pick<FixResult, 'kind' | 'append' | 'validKm' | 'penalizedKm' | 'speedMs'> {
    const anchor = this.anchor as Anchored
    const d = trackDistanceKm(anchor.point, next)
    const dtSec = Math.max(0.5, (at - anchor.at) / 1000)
    const speedMs = (d * 1000) / dtSec
    const minMoveKm = accuracy > 15 ? 0.01 : 0.008
    if (d < minMoveKm) {
      // Parado o casi: no se anexan puntos de ruido; el ancla queda y
      // el tiempo acumulado aclara la velocidad del siguiente fix.
      return { kind: 'noise', append: [], validKm: 0, penalizedKm: 0, speedMs: null }
    }
    if (speedMs <= maxSpeedMs) {
      this.slowStreak += 1
      if (this.slowStreak >= SLOW_FIXES_TO_EXIT) {
        // Segundo fix seguido dentro del tope: vuelve a rosa y este
        // segmento (recorrido a velocidad válida) sí suma.
        this.penalized = false
        this.slowStreak = 0
        this.autoPausedState = false
        this.stillWindowStart = at
        this.stillWindowDistKm = d
        const point: TrackPoint = { lat: next.lat, lng: next.lng }
        this.anchor = { point, at }
        return { kind: 'valid', append: [point], validKm: d, penalizedKm: 0, speedMs }
      }
    } else {
      this.slowStreak = 0
    }
    const point: TrackPoint = { lat: next.lat, lng: next.lng, penalized: true }
    this.anchor = { point, at }
    return { kind: 'penalized', append: [point], validKm: 0, penalizedKm: d, speedMs: null }
  }
}

/** Km penalizados de una ruta guardada (suma de segmentos azules).
 *  Rutas viejas sin `penalized` dan 0. */
export function penalizedKmOf(route: TrackPoint[]): number {
  let km = 0
  for (let i = 1; i < route.length; i++) {
    if (route[i].penalized) km += trackDistanceKm(route[i - 1], route[i])
  }
  return km
}
