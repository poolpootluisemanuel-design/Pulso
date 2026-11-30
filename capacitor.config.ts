import type { CapacitorConfig } from '@capacitor/cli';

// PULSO nativa (Capacitor 8): la misma web (dist) empaquetada como app
// Android (com.pulso.app). La web sigue desplegándose en Vercel igual:
// Capacitor solo lee dist, no cambia el build web.
// - backgroundColor: marfil PULSO mientras carga la app (paleta
//   cálida 2026-11-18; antes azul noche, que hacía un flash oscuro
//   al abrir porque la app ya es marfil).
// - El permiso de ubicación se pide en tiempo de ejecución; el de
//   segundo plano se declara en android/app/src/main/AndroidManifest.xml.
const config: CapacitorConfig = {
  appId: 'com.pulso.app',
  appName: 'PULSO',
  webDir: 'dist',
  backgroundColor: '#FFF9F0',
  plugins: {
    // Live Updates (Capgo, Fase 1) — autoalojado, modo manual:
    // la app no descarga ni aplica nada por su cuenta; el código
    // verifica después de cargar la pantalla principal (ver
    // src/lib/liveUpdates.ts) y el paquete se activa al siguiente
    // inicio. Endpoint propio en el VPS, NUNCA la nube de Capgo:
    // updateUrl/channelUrl apuntan a updates.mercaislamx.com y
    // statsUrl va vacío (estadísticas desactivadas) para que el
    // plugin no hable con plugin.capgo.app.
    // publicKey (cifrado v2, F2-3): llave pública RSA generada por
    // `npx @capgo/cli@8 key create` (par en ~/workspace/pulso-live-updates/keys/;
    // la PRIVADA nunca se commitea). El plugin la usa para descifrar
    // el checksum y la session key de cada paquete; sin firma válida
    // el paquete se rechaza.
    CapacitorUpdater: {
      autoUpdate: 'off',
      // El plugin espera la confirmación de que el paquete cargó bien
      // hasta 30 s (por defecto son 10 s): la carga inicial de PULSO
      // lee de Supabase con timeouts de 5 s por lectura, así que en
      // una conexión lenta confirmar a los 10 s sería prematuro y un
      // paquete bueno podría sufrir un regreso innecesario.
      appReadyTimeout: 30000,
      updateUrl: 'https://updates.mercaislamx.com/api/updates.php',
      channelUrl: 'https://updates.mercaislamx.com/api/channel.php',
      statsUrl: '',
      defaultChannel: 'pruebas',
      version: '1.0.0',
      publicKey: `-----BEGIN RSA PUBLIC KEY-----
MIIBCgKCAQEAwlg0B/PfgqRN4m+/KUtsntma4j8cjQQc7hrMA532EoB91TtSBGnw
W04zCglfYa/s5QhTxpSKkgvWHgcmgUJRP/HUr44ed8pcm34aG1DyJ+En7c+PpSPa
zN4CB8DcIcSZoQTkf4aWjaz+BfTqUMzVwTp507jYAmPgEJYkAXilsoWnmnnOUYG7
jv+CjySGc2pDX89Mnr35D10hcRsSk9uQDaHIVnAUBQtXEK0dnPsyPrzNrgus3+3X
Txg9BaC/SH+bHl5kfw++T2rsMuWSnhQD+peGw9jp874aHfQ1QAN262FGAsvGYvqM
UaB20/ihqwcUx1xxmRBG6ZXwGCj59Xwx5QIDAQAB
-----END RSA PUBLIC KEY-----`,
    },
  },
};

export default config;
