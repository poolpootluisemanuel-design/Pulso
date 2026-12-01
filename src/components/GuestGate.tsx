// Hoja que sale cuando un invitado toca algo que necesita cuenta:
// apuntarse, crear sesión, publicar, chatear o grabar con GPS.
// "Crear cuenta" sale del modo invitado y abre el registro;
// "Después" solo cierra la hoja y sigue explorando.
//
// Fase 5: pasa a BottomSheet (MapBottomSheet, spec §3.3.4), mismo
// tirador y z-40 que el resto de hojas; flota encima del muelle de
// música (.pulso-sheet-bottom) y la navegación y la mini-barra
// quedan visibles y sin tapar. NO descartable por arrastre ni por
// backdrop: el fondo no cierra al tocarlo y la hoja nunca baja a
// contraída (el estado se fija en media/expandida, para que los
// botones no se escondan); la única salida es el botón «Después»
// o «Crear mi cuenta gratis». Posición en el orden de atrás
// (spec §3.4 enmendado): hoja abierta — se cierra con atrás antes
// que el mapa y antes de volver a su pantalla (slot
// `close-guest-gate`, patrón ref existente). La lógica de invitado
// no se toca.
import { useState } from 'react'
import MapBottomSheet, { type SheetState } from './MapBottomSheet'
import { PulsoBtn } from './ui'

export default function GuestGate({ onCreateAccount, onClose, gpsActive = false }: { onCreateAccount: () => void; onClose: () => void; gpsActive?: boolean }) {
  // Sin contraída: una hoja que bloquea no puede esconder sus botones.
  const [sheet, setSheet] = useState<SheetState>('medium')
  return (
    <div className={`${gpsActive ? 'pulso-sheet-bottom-gps' : 'pulso-sheet-bottom'} fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl`} role="dialog" aria-label="Crea tu cuenta gratis para hacer esto">
      {/* Fondo: cubre hasta encima del muelle de música; la navegación
          y la mini-barra quedan fuera y visibles. Sin onClick: tocar
          fuera NO cierra (hoja no descartable). */}
      <div className="absolute inset-0 bg-night/70" />
      <MapBottomSheet
        title="Crea tu cuenta gratis para hacer esto"
        count={0}
        collapsedTitle="Crea tu cuenta gratis para hacer esto"
        sheetClassName="bg-base-100"
        state={sheet}
        onStateChange={(s) => setSheet(s === 'collapsed' ? 'medium' : s)}
        header={(
          <h3 className="text-xl font-black text-base-content">Crea tu cuenta gratis para hacer esto</h3>
        )}
      >
        <p className="text-sm leading-relaxed text-base-content/70">
          Apuntarte a sesiones, crear sesiones, publicar, chatear y grabar entrenamientos con GPS necesitan
          cuenta. Ver las sesiones, el mapa, las rutas, la comunidad y los negocios ya lo puedes hacer sin cuenta.
        </p>
        <div className="mt-4 space-y-2">
          <PulsoBtn variant="coral" className="w-full py-3 text-base" onClick={onCreateAccount}>
            Crear mi cuenta gratis
          </PulsoBtn>
          <button type="button" className="w-full py-2 text-sm font-bold text-base-content/70 underline" onClick={onClose}>
            Después
          </button>
        </div>
      </MapBottomSheet>
    </div>
  )
}
