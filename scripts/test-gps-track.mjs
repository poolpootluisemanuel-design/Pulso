// Simulación de secuencias GPS para el tramo azul penalizado (1.0.41).
// Corre la máquina real de src/lib/gpsTrack.ts (Node ≥22 quita tipos).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GpsTrackMachine, maxSpeedMsFor, penalizedKmOf } from '../src/lib/gpsTrack.ts'

// Avanzar hacia el norte: 1 grado de latitud ≈ 111.19 km.
const M = 1 / 111190
const north = (base, meters) => ({ lat: base.lat + meters * M, lng: base.lng })
const START = { lat: 21.24, lng: -86.73 }

function run(sport, fixes) {
  const machine = new GpsTrackMachine()
  machine.reset(START, 0)
  const points = [{ ...START }]
  let validKm = 0
  let penalizedKm = 0
  const results = []
  for (const [meters, atSec, accuracy = 5] of fixes) {
    const r = machine.fix(north(START, meters), atSec * 1000, accuracy, maxSpeedMsFor(sport))
    results.push(r)
    points.push(...r.append)
    validKm += r.validKm
    penalizedKm += r.penalizedKm
  }
  return { machine, points, validKm, penalizedKm, results }
}

const near = (a, b, tol = 0.005) => Math.abs(a - b) <= tol

// 1) Normal rosa suma: caminata 1.4 m/s, fixes cada 10 s (14 m).
{
  const fixes = Array.from({ length: 6 }, (_, i) => [(i + 1) * 14, (i + 1) * 10])
  const { points, validKm, penalizedKm } = run('Caminata', fixes)
  assert.ok(near(validKm, 0.084), `válidos ${validKm}`)
  assert.equal(penalizedKm, 0)
  assert.ok(points.every((p) => !p.penalized))
  console.log('ok normal rosa suma')
}

// 2) Rápido sostenido azul no suma y no congela: carrito a 8 m/s
//    (28.8 km/h) grabando Caminata (tope 2.5 m/s), fixes cada 2 s.
{
  const fixes = Array.from({ length: 15 }, (_, i) => [(i + 1) * 16, (i + 1) * 2])
  const { points, validKm, penalizedKm, results } = run('Caminata', fixes)
  assert.equal(validKm, 0, `válidos ${validKm}`)
  assert.ok(penalizedKm > 0.2, `penalizados ${penalizedKm}`)
  assert.ok(points.length > 10, `puntos ${points.length}: la ruta sigue`)
  assert.ok(points.slice(1).every((p) => p.penalized))
  assert.equal(results.at(-1).penalizedActive, true)
  assert.ok(results.every((r) => r.speedMs === null), 'penalizados no alimentan detección')
  console.log('ok rápido sostenido azul sin congelar')
}

// 3) Salto >200 m continuo (hueco de señal en Ciclismo): re-ancla azul
//    y sigue, sin el congelamiento de la racha >3.
{
  const fixes = [
    [14, 10], [28, 20], // válido
    [400, 50], [430, 52], [460, 54], [490, 56], [520, 58], // salto + sigue
  ]
  const { points, validKm, penalizedKm } = run('Ciclismo', fixes)
  assert.ok(near(validKm, 0.028), `válidos ${validKm}`)
  assert.ok(penalizedKm > 0.45, `penalizados ${penalizedKm}`)
  assert.ok(points.at(-1).penalized)
  console.log('ok salto >200 m continuo re-ancla azul')
}

// 4) Spike único que regresa: sin línea azul ni distancia fantasma.
{
  const fixes = [
    [14, 10], [28, 20],
    [500, 22], // spike
    [35, 25], [49, 35], // regresa cerca y sigue caminando
  ]
  const { points, validKm, penalizedKm, results } = run('Caminata', fixes)
  assert.equal(penalizedKm, 0)
  assert.ok(points.every((p) => !p.penalized))
  assert.ok(results.some((r) => r.spikeDiscarded))
  assert.ok(validKm > 0.03 && validKm < 0.06, `válidos ${validKm}`)
  console.log('ok spike único descartado')
}

// 5) Regreso lento: tras el tramo azul, 2 fixes dentro del tope
//    vuelven a rosa y suman desde ahí; el hueco azul no se cuenta.
{
  const fast = Array.from({ length: 6 }, (_, i) => [(i + 1) * 16, (i + 1) * 2]) // 96 m en 12 s
  const slow = [
    [96 + 14, 22], [96 + 28, 32], [96 + 42, 42], [96 + 56, 52], // 1.4 m/s
  ]
  const { points, validKm, penalizedKm, results } = run('Caminata', [...fast, ...slow])
  assert.ok(penalizedKm > 0.09, `penalizados ${penalizedKm}`)
  assert.ok(validKm > 0.02, `válidos tras regreso ${validKm}`)
  assert.equal(results.at(-1).penalizedActive, false)
  assert.ok(!points.at(-1).penalized, 'último punto rosa')
  assert.ok(points.some((p) => p.penalized), 'hubo tramo azul')
  console.log('ok regreso lento vuelve a rosa')
}

// 6) Guardar/restaurar: el color sobrevive JSON y penalizedKmOf lo lee;
//    ruta vieja sin campo = rosa, 0 penalizados.
{
  const fixes = Array.from({ length: 8 }, (_, i) => [(i + 1) * 16, (i + 1) * 2])
  const { points, penalizedKm } = run('Correr', fixes)
  const restored = JSON.parse(JSON.stringify(points))
  assert.ok(near(penalizedKmOf(restored), penalizedKm, 0.001))
  const vieja = [{ lat: 21.24, lng: -86.73 }, { lat: 21.25, lng: -86.73 }]
  assert.equal(penalizedKmOf(vieja), 0)
  console.log('ok guardar/restaurar color + ruta vieja rosa')
}

// 7) Ciclismo a velocidad de carrito (8 m/s < tope 15) con fixes
//    continuos: rosa y suma, como debió pasar en la captura.
{
  const fixes = Array.from({ length: 10 }, (_, i) => [(i + 1) * 16, (i + 1) * 2])
  const { validKm, penalizedKm } = run('Ciclismo', fixes)
  assert.ok(validKm > 0.14, `válidos ${validKm}`)
  assert.equal(penalizedKm, 0)
  console.log('ok ciclismo continuo bajo el tope suma rosa')
}

// 8) Regresión de integración: aviso visible, capa azul y persistencia.
{
  const tracker = readFileSync(new URL('../src/components/GpsTracker.tsx', import.meta.url), 'utf8')
  const map = readFileSync(new URL('../src/components/MapView.tsx', import.meta.url), 'utf8')
  assert.match(tracker, /Tramo penalizado en azul · no suma distancia/)
  assert.match(tracker, /penalizedKm/)
  assert.match(map, /route-penalized/)
  assert.match(map, /penalized/)
  console.log('ok regresión integración aviso/capa azul')
}

// 9) Fixes escasos >250 m (hueco de señal): no se congela en ningún
//    deporte; la consistencia es por velocidad, sin tope absoluto.
{
  const cic = run('Ciclismo', [[300, 10], [600, 20], [900, 30], [1200, 40]])
  assert.ok(cic.points.length >= 4 && cic.penalizedKm > 0.8, `ciclismo escaso ${cic.points.length} pts ${cic.penalizedKm} km`)
  const cam = run('Caminata', [[250, 180], [500, 360], [750, 540]])
  assert.ok(cam.points.length >= 3 && cam.penalizedKm > 0.4, `caminata escasa ${cam.points.length} pts`)
  const bajo = run('Ciclismo', [[260, 20], [520, 40], [780, 60]])
  assert.ok(bajo.points.length >= 3, `bajo tope escaso ${bajo.points.length} pts`)
  console.log('ok fixes escasos >250 m no congelan')
}

// 10) Terminar con candidato pendiente: la cola entra azul (flush).
{
  const machine = new GpsTrackMachine()
  machine.reset(START, 0)
  const r = machine.fix(north(START, 400), 10000, 5, maxSpeedMsFor('Ciclismo'))
  assert.equal(r.kind, 'candidate')
  const flushed = machine.flushCandidate()
  assert.equal(flushed.append.length, 1)
  assert.ok(flushed.append[0].penalized && flushed.penalizedKm > 0.39)
  assert.equal(machine.flushCandidate().append.length, 0)
  console.log('ok flush candidato al terminar')
}

console.log('PASS gps-track tramo azul 1.0.41')
