import type { ReactNode } from 'react'

/* Etapa 0: tema global único (claro marfil / oscuro deportivo).
   App es dueño del estado; Train y la cabecera usan este mismo
   interruptor, sin lógica duplicada ni tema isla en Entrenar. */
export function ThemeToggle({ dark, onToggle }: { dark: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={dark}
      aria-label={dark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
      title={dark ? 'Tema claro' : 'Tema oscuro'}
      className="pulso-press flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-base-200 text-base text-base-content select-none">
      <span aria-hidden="true">{dark ? '☀️' : '🌙'}</span>
    </button>
  )
}

// Fase 1 (spec §3.3): ui.tsx es el punto de migración. `PulsoCard`
// y `PulsoBtn` son RENOMBRES de `Card` y `Btn` (no alias nuevos):
// todos los call sites se actualizaron en esta fase. `Btn` pasa a
// ser un envoltorio de `btn` DaisyUI; `inputCls`/`selectCls` pasan
// a `input`/`select` DaisyUI con colores de tema. Los interiores
// de las pantallas conservan sus clases viejas hasta sus fases
// (Fases 2–4); solo el shell y estos componentes base cambian ahora.

export function PulsoCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  // Si quien usa la tarjeta ya trae su propio fondo (bg-night, bg-coral…),
  // NO se pone bg-base-100: antes ambos fondos convivían y Tailwind
  // resolvía el conflicto a favor de bg-white, así que la tarjeta de
  // racha (texto blanco sobre fondo oscuro) quedaba blanca con el texto
  // invisible — solo se veía el emoji 🔥. Ahora el fondo propio gana
  // siempre y el borde claro solo va en las tarjetas del tema.
  const hasBg = /bg-(night|coral|pulso|teal)/.test(className)
  return (
    <div className={`card pulso-card-shadow rounded-3xl p-4 text-base-content ${hasBg ? 'border-transparent' : 'border border-base-300 bg-base-100'} ${className}`}>
      {children}
    </div>
  )
}

const btnVariantCls = {
  coral: 'btn-primary',
  teal: 'btn-secondary',
  ghost: 'btn-ghost',
  dark: 'btn-neutral',
} as const
const btnSizeCls = { sm: 'btn-sm', md: 'btn-md', lg: 'btn-lg' } as const

export function PulsoBtn({
  children, onClick, variant = 'coral', size = 'md', type = 'button', disabled = false, className = '',
}: {
  children: ReactNode
  onClick?: () => void
  // Mapeo de variantes viejas → DaisyUI (spec §3.3.2): coral →
  // btn-primary (rosa fuerte, texto blanco), teal → btn-secondary
  // (lila; su texto es oscuro #2E1A3D desde la alineación de Fase 1,
  // 4.92:1, nunca blanco sobre lila), ghost → btn-ghost,
  // dark → btn-neutral.
  variant?: 'coral' | 'teal' | 'ghost' | 'dark'
  size?: 'sm' | 'md' | 'lg'
  type?: 'button' | 'submit'
  disabled?: boolean
  className?: string
}) {
  return (
    <button type={type} onClick={onClick} disabled={disabled}
      className={`pulso-press btn ${btnVariantCls[variant]} ${btnSizeCls[size]} min-h-11 rounded-full font-bold disabled:opacity-50 ${className}`}>
      {children}
    </button>
  )
}

export function Tag({ children }: { children: ReactNode }) {
  // Fondo y texto del tema global: text-base-content/70 mide
  // 5.35:1 en claro y 7.12:1 en oscuro (medido por /diseñador).
  return <span className="rounded-full bg-base-200 px-2.5 py-0.5 text-xs font-bold pulso-text-soft">{children}</span>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm font-semibold text-base-content">
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  )
}

// Fase 1: input/select DaisyUI con colores de tema (antes
// border-slate-200 + bg-night-50 + focus rosa manual). En DaisyUI 5
// `input` y `select` ya traen borde, radio y foco del tema
// (`input-bordered`/`select-bordered` no existen en v5).
export const inputCls = 'input w-full bg-base-100 text-base-content'
export const selectCls = 'select w-full bg-base-100 text-base-content'

export function Empty({ text }: { text: string }) {
  return <p className="rounded-3xl bg-base-200 px-4 py-8 text-center text-sm font-semibold pulso-text-soft">{text}</p>
}

// Segmented (spec §3.3.3, nuevo en Fase 1): el patrón de tabs
// internos que se repetía en App.tsx (Sesiones/Publicaciones/
// Buscar, Rutas/Negocios/Coaches). Píldora bg-base-200, activo
// bg-neutral text-white, inactivo text-base-content/70. Mismo
// componente para el filtro Siguiendo/Descubrir del feed (Fase 2).
export function Segmented<T extends string>({
  options, value, onChange, className = '',
}: {
  options: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
  className?: string
}) {
  return (
    <div className={`flex gap-2 rounded-full bg-base-200 p-1 ${className}`} role="tablist">
      {options.map((o) => (
        <button key={o.id} type="button" role="tab" aria-selected={value === o.id} onClick={() => onChange(o.id)}
          className={`pulso-press flex min-h-11 flex-1 items-center justify-center rounded-full py-2 text-sm font-bold ${value === o.id ? 'bg-neutral text-neutral-content shadow-md' : 'pulso-text-soft'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

// StatRow (spec §3.3.6): el `stats` de Entrenar reutilizado en
// Inicio («Esta semana»), Perfil (totales) y Retos. Valores con
// tabular-nums y unidad chica al lado del número.
export function StatRow({ items, className = '' }: {
  items: readonly { label: string; value: ReactNode; unit?: string }[]
  className?: string
}) {
  return (
    <div className={`stats stats-horizontal w-full bg-base-200 shadow-xs ${className}`}>
      {items.map((it) => (
        <div key={it.label} className="stat min-w-0 place-items-center px-1 py-3 text-center">
          {/* pulso-text-soft fuerza AA: el 60% de DaisyUI daba
              3.63:1 en claro. Etiqueta a 10px sin tracking ancho
              para que «ENTRENAMIENTOS» quepa a 360px sin desbordar;
              truncate es solo red de seguridad. */}
          <div className="stat-title max-w-full truncate text-[10px] font-bold uppercase tracking-[0.02em] pulso-text-soft">{it.label}</div>
          <div className="stat-value text-[length:var(--pulso-text-stat)] font-extrabold tabular-nums">
            {it.value}{it.unit ? <span className="stat-desc ml-1 pulso-text-soft">{it.unit}</span> : null}
          </div>
        </div>
      ))}
    </div>
  )
}

// Avatar (spec §3.3.7): una sola inicial en círculo, gradiente
// rosa → rosa oscuro, texto oscuro en claro. Tamaños 36/48/56 px
// según contexto (header 36, listas 48, cabecera de perfil 56).
export function Avatar({ name, size = 48, className = '' }: {
  name: string
  size?: 36 | 48 | 56
  className?: string
}) {
  const px = size === 36 ? 'h-9 w-9 text-base' : size === 56 ? 'h-14 w-14 text-2xl' : 'h-12 w-12 text-xl'
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pulso to-pulso-dark font-black text-night ${px} ${className}`} aria-hidden>
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

// AlertBanner (spec §3.3.9): los banners manuales de App.tsx
// (offline ámbar, error rojo, invitado rosa, sincronizando lila,
// update oscuro) pasan a `alert` de DaisyUI, mismo radio y mismo
// sitio (debajo del header, max-w-2xl). `action` es el botón
// opcional (Reintentar, Crear cuenta, Actualizar).
export function AlertBanner({
  variant = 'info', children, action, className = '',
}: {
  variant?: 'warning' | 'error' | 'info' | 'success'
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={`mx-auto mt-3 max-w-2xl px-4 ${className}`}>
      <div role="alert" className={`alert alert-${variant} rounded-3xl text-sm shadow-md`}>
        <span className="font-semibold">{children}</span>
        {action}
      </div>
    </div>
  )
}

// SectionTitle (spec §3.3.10): encabezado de sección único
// (título de sección text-lg font-bold), en vez de repetir
// `text-lg font-black text-night` en cada pantalla.
export function SectionTitle({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <h3 className={`text-lg font-black tracking-tight text-base-content ${className}`}>{children}</h3>
}

// ChipToggle (spec §3.3.11, enmienda 2026-12-01, Fase 4): chip de
// selección múltiple único. Seleccionado = bg-primary/15
// text-base-content con border-primary. Medido con luminancia
// relativa WCAG (tinte compuesto #FBE4E1 sobre marfil #FFF9F0):
// text-base-content 10,66:1, text-night 10,09:1. El patrón viejo
// text-primary 2,54:1 y text-pulso-dark 3,45:1 FALLAN AA — no se
// usan. Tampoco blanco sobre lila (bg-teal text-white 3,17:1).
export function ChipToggle({
  selected, onClick, children, size = 'md', className = '',
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
  size?: 'md' | 'sm'
  className?: string
}) {
  const sizeCls = size === 'sm' ? 'min-h-11 px-3 py-1 text-xs font-bold' : 'min-h-11 px-4 py-1.5 text-sm font-semibold'
  return (
    <button type="button" aria-pressed={selected} onClick={onClick}
      className={`pulso-press rounded-full border ${sizeCls} ${selected ? 'border-primary bg-primary/15 text-base-content' : 'border-base-300 bg-base-100 pulso-text-soft'} ${className}`}>
      {children}
    </button>
  )
}
