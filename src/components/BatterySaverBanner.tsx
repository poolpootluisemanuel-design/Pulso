// Banner de ahorro de energía (B3, texto y pantalla exactos de la
// maqueta): banner suave #FFF6E8 con el texto literal de la maqueta,
// botón «Cómo apagarlo» (abre la pantalla de detalle a pantalla
// completa con los 3 pasos Samsung) y X para ignorar.
// - El banner se muestra SOLO cuando se detecta que el ahorro está
//   ACTIVADO de verdad (PowerManager, plugin nativo PulsoPower).
//   Si no se puede detectar (web o sin plugin) o está apagado, no se
//   muestra nada: sin banner informativo genérico.
// - «Entendido» cierra el detalle y esconde el banner (ya lo vio);
//   «Seguir con el ahorro activado» cierra el detalle y también lo
//   esconde: graba sabiendo que la ruta puede salir con huecos.
import { useEffect, useState } from 'react'
import { isPowerSaveMode } from '../lib/powerSave'
import { PulsoBtn } from './ui'

const BANNER_TEXT =
  'Ahorro de energía activado. Puede pausar tu GPS en segundo plano y tu ruta puede salir con huecos. Si puedes, apágalo antes de grabar.'

export default function BatterySaverBanner() {
  const [isOn, setIsOn] = useState(false)
  // Ignorado en esta sesión (la X o cualquiera de los dos botones
  // del detalle lo esconde hasta la próxima vez que se monte).
  const [hidden, setHidden] = useState(false)
  // Pantalla de detalle a pantalla completa (los 3 pasos Samsung).
  const [showDetail, setShowDetail] = useState(false)

  useEffect(() => {
    let alive = true
    void isPowerSaveMode().then((v) => {
      if (!alive) return
      setIsOn(v === true)
    })
    return () => { alive = false }
  }, [])

  if (!isOn || hidden) return null

  return (
    <>
      <div role="status" className="flex items-start gap-2 rounded-3xl px-3 py-2 text-left shadow-md" style={{ backgroundColor: '#FFF6E8' }}>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold" style={{ color: '#4A2E28' }}>
            {BANNER_TEXT}
          </p>
          <button
            type="button"
            onClick={() => setShowDetail(true)}
            className="mt-1 text-sm font-black underline"
            style={{ color: '#4A2E28' }}
          >
            Cómo apagarlo
          </button>
        </div>
        <button
          type="button"
          onClick={() => setHidden(true)}
          aria-label="Ignorar aviso de ahorro de energía"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-black"
          style={{ backgroundColor: 'rgba(0,0,0,0.08)', color: '#4A2E28' }}
        >
          ✕
        </button>
      </div>

      {showDetail && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-base-100">
          <div className="mx-auto max-w-lg space-y-4 p-4 pb-24">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-2xl font-black text-base-content">Ahorro de energía</h2>
              <button
                type="button"
                onClick={() => setShowDetail(false)}
                aria-label="Cerrar cómo apagar el ahorro de energía"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-base-200 text-lg font-black text-base-content"
              >
                ✕
              </button>
            </div>
            <p className="text-sm text-base-content/70">
              Con el ahorro activado, Android puede pausar tu GPS en segundo plano y tu ruta puede salir con huecos. Apágalo antes de grabar:
            </p>
            <ol className="space-y-3">
              <li className="flex gap-3 rounded-2xl bg-base-200 p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pulso text-sm font-black text-night">1</span>
                <p className="text-sm font-semibold text-base-content">Abre Ajustes → Batería</p>
              </li>
              <li className="flex gap-3 rounded-2xl bg-base-200 p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pulso text-sm font-black text-night">2</span>
                <p className="text-sm font-semibold text-base-content">Desactiva el interruptor de ahorro de energía</p>
              </li>
              <li className="flex gap-3 rounded-2xl bg-base-200 p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pulso text-sm font-black text-night">3</span>
                <p className="text-sm font-semibold text-base-content">Deja PULSO sin restricciones: Ajustes → Aplicaciones → PULSO → Batería, Sin restricciones</p>
              </li>
            </ol>
            <PulsoBtn
              variant="coral"
              className="w-full"
              onClick={() => { setShowDetail(false); setHidden(true) }}
            >
              Entendido
            </PulsoBtn>
            <PulsoBtn
              variant="ghost"
              className="w-full"
              onClick={() => { setShowDetail(false); setHidden(true) }}
            >
              Seguir con el ahorro activado
            </PulsoBtn>
          </div>
        </div>
      )}
    </>
  )
}
