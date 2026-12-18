import type { ReactNode, InputHTMLAttributes, ButtonHTMLAttributes } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/utils';

/** Marca de la app. El punto rojo es el acento de la casa. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('select-none whitespace-nowrap text-[15px] font-semibold uppercase leading-7 tracking-[0.16em] text-[#1A1A1A]', className)}>
      Esmaltes Rosier<span className="text-[#EE3B2B]">.</span>
    </span>
  );
}

/** Cabecera de página: título grande y, debajo en móvil o a la derecha en
 * escritorio, las acciones (buscador, filtros...). */
export function PageHeader({ title, subtitle, actions, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn('mb-4 flex flex-col gap-4 lg:mb-6 lg:flex-row lg:items-center lg:justify-between lg:gap-6', className)}>
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-[34px] tracking-[-0.6px] text-[#1A1A1A]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm leading-5 text-[#6B6B6B]">{subtitle}</p>}
      </div>
      {actions && <div className="flex w-full min-w-0 items-center gap-2 lg:w-auto">{actions}</div>}
    </header>
  );
}

export function SearchField({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={cn('flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-[#E6E6E6] bg-[#FDFDFD] px-4 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#1A1A1A] lg:w-72 lg:flex-none', className)}>
      <Search size={19} strokeWidth={1.7} className="shrink-0 text-[#737373]" aria-hidden="true" />
      <input type="search" enterKeyHint="search" className="w-full min-w-0 border-0 bg-transparent p-0 text-sm outline-none placeholder:text-[#737373]" {...props} />
    </label>
  );
}

/** Botón contorneado en píldora (Filtros, Seleccionar varios...). */
export function PillButton({ active, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'relative inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border px-4 text-[13px] font-medium transition-colors [&_svg]:shrink-0',
        active ? 'border-[#E4D7C6] bg-[#F9EEE2] [&_svg]:text-[#EE3B2B]' : 'border-[#E6E6E6] bg-[#FDFDFD] hover:bg-[#F2F2F2]',
        'disabled:cursor-default disabled:opacity-60',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] shadow-[0_4px_12px_rgba(0,0,0,0.035)]', className)}>{children}</div>;
}

const SWATCHES: Record<string, string> = {
  blanco: '#FDFDFD', negro: '#1F1F1F', azul: '#6583A4', rojo: '#BA5146', amarillo: '#DAB741', verde: '#638767',
  naranja: '#D9833E', morado: '#89668F', 'púrpura': '#89668F', purpura: '#89668F', 'marrón': '#7A5A43', marron: '#7A5A43',
  gris: '#999B99', transparente: 'transparent', rosa: '#D99AA5', celeste: '#9CC3DD', turquesa: '#4FA7A0', beige: '#D8C7A8',
};
export function swatchFor(color?: string) {
  if (!color) return '#E6E6E6';
  const key = color.trim().toLowerCase().split(/[\s(]/)[0];
  return SWATCHES[key] ?? '#E6E6E6';
}
export function Swatch({ color }: { color?: string }) {
  const bg = swatchFor(color);
  return (
    <i
      aria-hidden="true"
      className="inline-block h-[11px] w-[11px] flex-none rounded-full border border-black/15"
      style={{ background: bg === 'transparent' ? 'repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 50% / 6px 6px' : bg }}
    />
  );
}

const STATUS_DOT: Record<string, string> = {
  published: '#4DBD79', validated: '#6583A4', pending: '#DAB741', draft: '#A3A3A3', archived: '#EE3B2B',
};
const STATUS_TEXT: Record<string, string> = {
  published: '#246B46', validated: '#2F4B6B', pending: '#7A5A00', draft: '#4A4A4A', archived: '#C5221A',
};
export function StatusPill({ status, label, className }: { status: string; label: string; className?: string }) {
  return (
    <span
      className={cn('inline-flex items-center gap-[7px] rounded-full bg-[#FDFDFD] px-[11px] py-[7px] text-xs font-bold leading-4 shadow-[0_2px_6px_rgba(0,0,0,0.08)]', className)}
      style={{ color: STATUS_TEXT[status] ?? '#4A4A4A' }}
    >
      <i className="h-2 w-2 rounded-full" style={{ background: STATUS_DOT[status] ?? '#A3A3A3' }} />
      {label}
    </span>
  );
}

export function Initial({ name, className }: { name?: string; className?: string }) {
  return (
    <span className={cn('flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#EFE6D8] text-[11px] text-[#1A1A1A]', className)}>
      {(name || '?').trim().charAt(0).toUpperCase()}
    </span>
  );
}
