import { useEffect, useMemo, useState } from 'react';
import { PackageSearch } from 'lucide-react';
import { SearchField, PillButton } from './ui';
import { glazeRepo } from '../lib/glazesRepo';
import { Glaze } from '../types';
import { cn, matchesSearch } from '../lib/utils';

type InventoryFilter = 'all' | 'high' | 'medium' | 'low';

const INVENTORY_STEPS = [0, 25, 50, 75, 100];

export default function SettingsPanel() {
  const [glazes, setGlazes] = useState<Glaze[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<InventoryFilter>('all');

  useEffect(() => glazeRepo.subscribeAll(
    (items) => { setGlazes(items); setLoading(false); },
    error => { console.error('Error cargando el inventario:', error); setLoading(false); },
  ), []);

  const updateInventory = async (id: string, level: number) => {
    try {
      await glazeRepo.update(id, { inventoryLevel: level });
    } catch (error) {
      console.error('Error updating inventory:', error);
      alert(error instanceof Error ? error.message : 'No se pudo actualizar el inventario.');
    }
  };

  const getInventoryTone = (level?: number) => {
    if (level === undefined) return { text: 'text-[#6B6B6B]', badge: 'bg-[#F2F2F2]', bar: '#A3A3A3' };
    if (level <= 25) return { text: 'text-[#C5221A]', badge: 'bg-[#FCE6E4]', bar: '#EE3B2B' };
    if (level <= 50) return { text: 'text-[#7A5A00]', badge: 'bg-[#FBF1D3]', bar: '#DAB741' };
    return { text: 'text-[#246B46]', badge: 'bg-[#E3F4EA]', bar: '#4DBD79' };
  };

  const filteredGlazes = useMemo(() => {
    return glazes.filter((glaze) => {
      const matchesQuery = matchesSearch(searchQuery, glaze.name, glaze.code, glaze.color);

      const level = glaze.inventoryLevel;
      const matchesFilter =
        activeFilter === 'all' ||
        (activeFilter === 'high' && level !== undefined && level > 50) ||
        (activeFilter === 'medium' && level !== undefined && level > 25 && level <= 50) ||
        (activeFilter === 'low' && (level === undefined || level <= 25));

      return matchesQuery && matchesFilter;
    });
  }, [activeFilter, glazes, searchQuery]);

  const counts = {
    all: glazes.length,
    high: glazes.filter(g => g.inventoryLevel !== undefined && g.inventoryLevel > 50).length,
    medium: glazes.filter(g => g.inventoryLevel !== undefined && g.inventoryLevel > 25 && g.inventoryLevel <= 50).length,
    low: glazes.filter(g => g.inventoryLevel === undefined || g.inventoryLevel <= 25).length,
  };

  if (loading) {
    return <div className="py-20 text-center text-sm text-[#6B6B6B]">Cargando inventario…</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SearchField
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Buscar esmaltes..."
          aria-label="Buscar en el inventario"
          className="w-full flex-none lg:w-80"
        />
        <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none] lg:mx-0 lg:px-0 lg:pb-0" role="group" aria-label="Filtrar por nivel">
          {([
            { key: 'all', label: 'Todos' },
            { key: 'low', label: 'Bajo' },
            { key: 'medium', label: 'Medio' },
            { key: 'high', label: 'Alto' },
          ] as const).map((option) => (
            <PillButton
              key={option.key}
              active={activeFilter === option.key}
              aria-pressed={activeFilter === option.key}
              onClick={() => setActiveFilter(option.key)}
              className="h-10"
            >
              {option.label}
              <span className="text-[#737373] tabular-nums">{counts[option.key]}</span>
            </PillButton>
          ))}
        </div>
      </div>

      {filteredGlazes.length === 0 ? (
        <div className="rounded-2xl bg-[#FDFDFD] p-8 text-center">
          <PackageSearch size={22} strokeWidth={1.7} className="mx-auto mb-3 text-[#A3A3A3]" />
          <p className="text-sm text-[#6B6B6B]">No hay esmaltes con ese criterio.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredGlazes.map((glaze) => {
            const level = glaze.inventoryLevel ?? 0;
            const tone = getInventoryTone(glaze.inventoryLevel);
            return (
              <article key={glaze.id} className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)]">
                <div className="flex items-center gap-3">
                  {glaze.mainImage ? (
                    <img src={glaze.mainImage} alt="" referrerPolicy="no-referrer" className="h-14 w-14 shrink-0 rounded-xl bg-[#EFE6D8] object-cover" />
                  ) : (
                    <span className="h-14 w-14 shrink-0 rounded-xl bg-[#EFE6D8]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h3 className="line-clamp-2 text-[15px] font-bold leading-5 tracking-[-0.15px]">{glaze.name}</h3>
                    <p className="mt-0.5 text-xs text-[#737373] tabular-nums">{glaze.code}</p>
                  </div>
                  <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-bold tabular-nums', tone.badge, tone.text)}>
                    {glaze.inventoryLevel === undefined ? 'Sin datos' : `${glaze.inventoryLevel} %`}
                  </span>
                </div>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#EFEFEF]" aria-hidden="true">
                  <div className="h-full rounded-full transition-[width] duration-300 ease-out" style={{ width: `${Math.max(0, Math.min(level, 100))}%`, background: tone.bar }} />
                </div>
                <div className="mt-3 grid grid-cols-5 gap-1 rounded-xl bg-[#F5F5F5] p-1" role="group" aria-label={`Nivel de ${glaze.name}`}>
                  {INVENTORY_STEPS.map((step) => {
                    const isActive = glaze.inventoryLevel === step;
                    return (
                      <button
                        key={step}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => updateInventory(glaze.id!, step)}
                        className={cn(
                          'h-9 rounded-lg text-xs font-semibold tabular-nums transition-colors',
                          isActive ? 'bg-[#1A1A1A] text-white' : 'text-[#6B6B6B] hover:bg-[#FDFDFD]',
                        )}
                      >
                        {step}
                      </button>
                    );
                  })}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
