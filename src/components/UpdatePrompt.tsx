// Modal "Hay una actualización": sale al abrir la app cuando
// version.json remoto trae un versionCode mayor que el instalado.
// "Actualizar ahora" abre el enlace directo del APK nuevo con
// openExternalUrl (en la app nativa window.open se ignora en
// silencio). OJO: cada build lleva una llave debug nueva, así que
// el APK NO se instala encima: hay que desinstalar la versión
// anterior primero y luego instalar esta. "Después" lo cierra
// y vuelve a salir la próxima vez que se abra la app.
//
// Fase 5: pasa a BottomSheet (MapBottomSheet, spec §3.3.4), mismo
// tirador y z-40 que el resto de hojas; flota encima del muelle de
// música (.pulso-sheet-bottom) y la navegación y la mini-barra
// quedan visibles y sin tapar. El fondo no cierra (como antes: solo
// «Después»). Posición en el orden de atrás (spec §3.4 enmendado):
// después del mapa (slot `dismiss-update`, patrón ref existente).
// La lógica de actualización no se toca.
import type { RemoteVersion } from '../lib/appUpdate'
import { openExternalUrl } from '../lib/openExternal'
import MapBottomSheet from './MapBottomSheet'
import { PulsoBtn, PulsoCard } from './ui'

export default function UpdatePrompt({ version, onLater, gpsActive = false }: { version: RemoteVersion; onLater: () => void; gpsActive?: boolean }) {
  return (
    <div className={`${gpsActive ? 'pulso-sheet-bottom-gps' : 'pulso-sheet-bottom'} fixed inset-x-0 top-0 z-40 mx-auto w-full max-w-2xl`} role="dialog" aria-label="Hay una actualización">
      {/* Fondo: cubre hasta encima del muelle de música; la navegación
          y la mini-barra quedan fuera y visibles. Sin onClick: tocar
          fuera NO lo descarta (como antes). */}
      <div className="absolute inset-0 bg-night/70" />
      <MapBottomSheet
        title="Hay una actualización"
        count={0}
        collapsedTitle="⬆️ Hay una actualización"
        sheetClassName="bg-base-100"
        header={(
          <h3 className="text-xl font-black text-base-content">Hay una actualización</h3>
        )}
      >
        <PulsoCard className="!p-5 text-center">
          <p className="text-4xl">⬆️</p>
          <p className="mt-1 text-sm text-base-content/70">
            Versión nueva {version.versionName}. Si ya tienes PULSO, desinstala la versión anterior primero y luego instala esta.
          </p>
          {version.notes.length > 0 && (
            <ul className="mx-auto mt-3 max-w-sm space-y-1 text-left text-sm text-base-content">
              {version.notes.map((n) => (
                <li key={n}>• {n}</li>
              ))}
            </ul>
          )}
          <div className="mt-4 space-y-2">
            <PulsoBtn
              variant="coral"
              className="w-full"
              onClick={() => void openExternalUrl(version.apkUrl)}
            >
              Actualizar ahora
            </PulsoBtn>
            <PulsoBtn variant="ghost" className="w-full" onClick={onLater}>
              Después
            </PulsoBtn>
          </div>
        </PulsoCard>
      </MapBottomSheet>
    </div>
  )
}
