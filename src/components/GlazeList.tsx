import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { glazeRepo, toMillis, type GlazeRepoError } from '../lib/glazesRepo';
import { Glaze, GlazeStatus, UserProfile } from '../types';
import { STATUS_LABELS, ORTON_CONES, matchesOrtonCone } from '../constants';
import { motion, AnimatePresence } from 'motion/react';
import { Edit2, Eye, MoreVertical, Tag, CheckSquare, Download, X, Check, Loader2, Filter, RotateCcw, Trash2, ChevronDown, AlertTriangle } from 'lucide-react';
import { PageHeader, SearchField, PillButton, Swatch, StatusPill, Initial } from './ui';
import { cn, matchesSearch } from '../lib/utils';

const FILTER_OPTIONS = {
  colors: ['Blanco', 'Negro', 'Azul', 'Rojo', 'Amarillo', 'Verde', 'Naranja', 'Morado', 'Marrón', 'Gris', 'Transparente'],
  finishes: ['Brillante', 'Mate', 'Satinado', 'Metálico', 'Opaco', 'Translúcido', 'Transparente', 'Cristalino', 'Texturizado'],
  textures: ['Liso', 'Sedoso', 'Rugoso', 'Arenoso', 'Moteado', 'Craquelado', 'Lava / volcánico', 'Piel de naranja', 'Escurrido controlado'],
  usages: ['Apto para vajilla / food safe', 'Decorativo'],
  families: ['Borosilicato', 'Feldespático', 'Litio', 'Zinc', 'Magnesio', 'Cenizas', 'Alta alúmina', 'Baja expansión'],
};

export interface GlazeListFilters {
  color?: string;
  finish?: string;
  texture?: string;
  chemicalFamily?: string;
  temperature?: string;
  status?: string;
}

interface GlazeListProps {
  title?: string;
  searchQuery?: string;
  onSearchChange?: (value: string) => void;
  filtersOpen?: boolean;
  onToggleFilters?: () => void;
  activeFilters?: GlazeListFilters;
  statusScope?: GlazeStatus[];
  highlightInventoryAlerts?: boolean;
  showStatusFilter?: boolean;
  showDraftCopies?: boolean;
  profile?: UserProfile | null;
  onSelect: (id: string, copyIndex?: number | null) => void;
  onEdit: (id: string, copyIndex?: number | null) => void;
}

type DisplayGlaze = Glaze & {
  displayId: string;
  parentId: string;
  copyIndex: number | null;
  isCopy: boolean;
};


const isPublishedStatus = (status: GlazeStatus) => status === 'published';

const getSortableDate = toMillis;

/** Fichas pintadas de golpe. El resto aparece al acercarse al final de la
 * lista: con 140+ fichas y fotos incrustadas, pintarlas todas bloqueaba el
 * móvil varios segundos al abrir el repositorio. */
const PAGE_SIZE = 24;

export default function GlazeList({
  title = 'Repositorio',
  searchQuery = '',
  onSearchChange,
  filtersOpen = false,
  onToggleFilters,
  activeFilters = {},
  statusScope,
  highlightInventoryAlerts = false,
  showStatusFilter = false,
  showDraftCopies = false,
  profile = null,
  onSelect,
  onEdit
}: GlazeListProps) {
  const [glazes, setGlazes] = useState<Glaze[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [filterColor, setFilterColor] = useState('');
  const [filterFinish, setFilterFinish] = useState('');
  const [filterTexture, setFilterTexture] = useState('');
  const [filterUsage, setFilterUsage] = useState('');
  const [filterTemperature, setFilterTemperature] = useState('');
  const [filterFamily, setFilterFamily] = useState('');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [localSearch, setLocalSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<GlazeStatus | ''>('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    const unsubscribe = glazeRepo.subscribeAll(
      (items) => {
        setGlazes(items);
        setLoading(false);
      },
      (error: GlazeRepoError) => {
        console.error('Error cargando el repositorio:', error);
        setLoadError(error.message);
        setLoading(false);
      },
    );
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, JSON.stringify(activeFilters), filterColor, filterFinish, filterTexture, filterUsage, filterTemperature, filterFamily, localSearch, filterStatus]);

  // Carga incremental: al acercarse el final de la lista se pintan más fichas.
  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadMoreRef = useCallback((node: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    if (!node || typeof IntersectionObserver === 'undefined') return;
    observerRef.current = new IntersectionObserver(
      (entries) => {
        if (entries.some(entry => entry.isIntersecting)) setVisibleCount(count => count + PAGE_SIZE);
      },
      { rootMargin: '800px 0px' },
    );
    observerRef.current.observe(node);
  }, []);
  useEffect(() => () => observerRef.current?.disconnect(), []);

  const toggleSelection = (id: string) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const activeLocalFilterCount = [filterColor, filterFinish, filterTexture, filterUsage, filterTemperature, filterFamily, localSearch, filterStatus].filter(Boolean).length;
  const hasActiveFilters = activeLocalFilterCount > 0;

  const clearFilters = () => {
    setFilterColor('');
    setFilterFinish('');
    setFilterTexture('');
    setFilterUsage('');
    setFilterTemperature('');
    setFilterFamily('');
    setLocalSearch('');
    setFilterStatus('');
  };

  const displayGlazes: DisplayGlaze[] = glazes.flatMap((glaze) => {
    if (!glaze.id) return [];

    const original: DisplayGlaze = {
      ...glaze,
      displayId: glaze.id,
      parentId: glaze.id,
      copyIndex: null,
      isCopy: false,
    };

    const copies = (glaze.copies || []).flatMap((copy, index) => {
      const isVisibleCatalogCopy = copy.status === 'published' || copy.status === 'validated';
      const isVisibleDraftCopy = showDraftCopies && (copy.status === 'draft' || copy.status === 'pending');
      if (!isVisibleCatalogCopy && !isVisibleDraftCopy) return [];

      return [{
        ...glaze,
        ...copy,
        id: glaze.id,
        copies: glaze.copies,
        displayId: `${glaze.id}-copy-${copy.copyId || index}`,
        parentId: glaze.id!,
        copyIndex: index,
        isCopy: true,
      } as DisplayGlaze];
    });

    return [original, ...copies];
  });

  const baseFilteredGlazes = displayGlazes.filter(glaze => {
    const effectiveQuery = localSearch || searchQuery || '';
    if (effectiveQuery.trim()) {
      if (!matchesSearch(effectiveQuery, glaze.name, glaze.code, glaze.color)) return false;
    }

    if (filterColor && glaze.color !== filterColor) return false;
    if (filterFinish && glaze.finish !== filterFinish) return false;
    if (filterTexture && glaze.texture !== filterTexture) return false;
    if (filterUsage && (!glaze.usage || !glaze.usage.includes(filterUsage))) return false;
    if (filterTemperature && !matchesOrtonCone(glaze.temperature, filterTemperature)) return false;
    if (filterFamily && glaze.chemicalFamily !== filterFamily) return false;

    if (showStatusFilter && filterStatus && glaze.status !== filterStatus) return false;

    if (statusScope && !(showStatusFilter && filterStatus) && !statusScope.includes(glaze.status)) return false;

    if (activeFilters.color && glaze.color !== activeFilters.color) return false;
    if (activeFilters.finish && glaze.finish !== activeFilters.finish) return false;
    if (activeFilters.texture && glaze.texture !== activeFilters.texture) return false;
    if (activeFilters.temperature && !matchesOrtonCone(glaze.temperature, String(activeFilters.temperature))) return false;
    if (activeFilters.chemicalFamily && glaze.chemicalFamily !== activeFilters.chemicalFamily) return false;
    if (activeFilters.status && glaze.status !== activeFilters.status) return false;

    return true;
  });

  const filteredGlazes = statusScope?.some(isPublishedStatus)
    ? Object.values(
        baseFilteredGlazes.reduce<Record<string, DisplayGlaze>>((officialByParent, glaze) => {
          if (!isPublishedStatus(glaze.status)) return officialByParent;
          const current = officialByParent[glaze.parentId];
          const currentDate = getSortableDate(current?.updatedAt || current?.createdAt);
          const nextDate = getSortableDate(glaze.updatedAt || glaze.createdAt);
          if (!current || nextDate >= currentDate) {
            officialByParent[glaze.parentId] = glaze;
          }
          return officialByParent;
        }, {})
      )
    : baseFilteredGlazes;
  const inventoryAlertThreshold = 25;
  const alertGlazes = filteredGlazes.filter(
    glaze => glaze.inventoryLevel !== undefined && glaze.inventoryLevel <= inventoryAlertThreshold
  );
  const regularGlazes = filteredGlazes.filter(
    glaze => glaze.inventoryLevel === undefined || glaze.inventoryLevel > inventoryAlertThreshold
  );

  // Ordena por fecha de última edición/guardado (más reciente primero) para que,
  // tras guardar una ficha, aparezca la primera en el listado.
  const byRecentFirst = (a: DisplayGlaze, b: DisplayGlaze) =>
    getSortableDate(b.updatedAt || b.createdAt) - getSortableDate(a.updatedAt || a.createdAt);
  const sortedAlertGlazes = [...alertGlazes].sort(byRecentFirst);
  const sortedRegularGlazes = [...regularGlazes].sort(byRecentFirst);
  const sortedFilteredGlazes = [...filteredGlazes].sort(byRecentFirst);

  const listGlazes = highlightInventoryAlerts ? sortedRegularGlazes : sortedFilteredGlazes;
  const pagedGlazes = listGlazes.slice(0, visibleCount);
  const remainingCount = Math.max(0, listGlazes.length - pagedGlazes.length);

  const handleBulkExport = async () => {
    const selectedGlazes = filteredGlazes.filter(g => selectedIds.includes(g.displayId));
    if (selectedGlazes.length === 0) return;
    setIsExporting(true);
    try {
      // jsPDF pesa mucho: se carga solo al exportar.
      const { generateBulkPDF } = await import('../lib/pdfUtils');
      await generateBulkPDF(selectedGlazes);
      setIsSelectionMode(false);
      setSelectedIds([]);
    } catch (error) {
      console.error('Error exporting PDF:', error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleBulkDelete = async () => {
    const targets = filteredGlazes.filter(g => selectedIds.includes(g.displayId));
    if (targets.length === 0) return;
    const confirmed = window.confirm(`¿Eliminar ${targets.length} ficha${targets.length === 1 ? '' : 's'}? Esta acción no se puede deshacer.`);
    if (!confirmed) return;
    setIsDeleting(true);
    try {
      const originalTargets = targets.filter(g => !g.isCopy);
      const copyTargetsByParent = targets
        .filter(g => g.isCopy && g.copyIndex !== null && !originalTargets.some(original => original.parentId === g.parentId))
        .reduce<Record<string, number[]>>((groups, glaze) => {
          groups[glaze.parentId] = [...(groups[glaze.parentId] || []), glaze.copyIndex as number];
          return groups;
        }, {});

      await Promise.all(originalTargets.map(g => glazeRepo.remove(g.parentId)));
      await Promise.all(Object.entries(copyTargetsByParent).map(([parentId, copyIndexes]) =>
        glazeRepo.removeCopies(parentId, copyIndexes),
      ));
      setIsSelectionMode(false);
      setSelectedIds([]);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudieron eliminar las fichas seleccionadas.');
    } finally {
      setIsDeleting(false);
    }
  };

  const isAdmin = profile?.role === 'admin';
  const filterCount = activeLocalFilterCount;

  const header = (
    <PageHeader
      title={title}
      className="px-1 lg:px-0"
      actions={
        <>
          <SearchField
            value={searchQuery}
            onChange={(e) => onSearchChange?.(e.target.value)}
            placeholder="Buscar esmaltes..."
            aria-label="Buscar esmaltes por nombre, código o color"
          />
          <PillButton active={filtersOpen || filterCount > 0} onClick={onToggleFilters} aria-expanded={filtersOpen} aria-controls="glaze-filters">
            <Filter size={18} strokeWidth={1.7} />
            Filtros
            {filterCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#1A1A1A] px-1.5 text-[11px] font-bold text-white">{filterCount}</span>
            )}
          </PillButton>
        </>
      }
    />
  );

  if (loading) {
    return (
      <div>
        {header}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Cargando fichas">
          {[0, 1, 2].map(i => (
            <div key={i} className="overflow-hidden rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD]">
              <div className="aspect-[1.55] animate-pulse bg-[#EFE6D8]/60" />
              <div className="space-y-2 p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-[#EFEFEF]" />
                <div className="h-3 w-1/3 animate-pulse rounded bg-[#EFEFEF]" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div>
        {header}
        <div role="alert" className="rounded-2xl bg-[#FCE6E4] p-5 text-sm leading-5 text-[#C5221A]">
          No se pudo cargar el repositorio: {loadError}
        </div>
      </div>
    );
  }

  const selectField = (label: string, value: string, onChange: (v: string) => void, options: { value: string; label: string }[], className?: string) => (
    <label className={cn('relative min-w-0', className)}>
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className={cn(
          'h-11 w-full appearance-none truncate rounded-[10px] border pl-3 pr-8 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A1A1A]',
          value ? 'border-[#DFD3C3] bg-[#F9EEE2] font-medium' : 'border-[#E6E6E6] bg-[#F5F5F5]',
        )}
      >
        <option value="">{label}</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown size={15} strokeWidth={1.7} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#737373]" />
    </label>
  );
  const opts = (list: string[]) => list.map(v => ({ value: v, label: v }));

  const renderCard = (glaze: DisplayGlaze, i: number, alert = false) => {
    const selected = selectedIds.includes(glaze.displayId);
    const created = toMillis(glaze.createdAt);
    const menuOpen = openMenuId === glaze.displayId;
    return (
      <motion.article
        key={glaze.displayId}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: Math.min(i, 6) * 0.03, duration: 0.2 }}
        className={cn(
          'group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-[#FDFDFD] shadow-[0_4px_12px_rgba(0,0,0,0.035)] transition-shadow hover:shadow-[0_6px_18px_rgba(0,0,0,0.07)]',
          selected ? 'border-[#EE3B2B] outline outline-2 -outline-offset-2 outline-[#EE3B2B]' : 'border-[#E6E6E6]',
        )}
      >
        <button
          type="button"
          onClick={() => (isSelectionMode ? toggleSelection(glaze.displayId) : onSelect(glaze.parentId, glaze.copyIndex))}
          aria-pressed={isSelectionMode ? selected : undefined}
          aria-label={isSelectionMode ? `Seleccionar ${glaze.name}` : `Abrir ${glaze.name}`}
          className="relative block aspect-[1.55] w-full overflow-hidden bg-[#EFE6D8]"
        >
          {glaze.mainImage ? (
            <img
              src={glaze.mainImage}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transition-none"
              alt=""
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className="flex h-full items-center justify-center text-xs text-[#6B6B6B]">Sin foto</span>
          )}
          <StatusPill status={glaze.status} label={STATUS_LABELS[glaze.status]} className="absolute left-3 top-3" />
          {isSelectionMode && (
            <span className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-[#FDFDFD] shadow-[0_2px_6px_rgba(0,0,0,0.08)]">
              <span className={cn('flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border-2', selected ? 'border-[#C5221A] bg-[#C5221A] text-white' : 'border-[#A3A3A3]')}>
                {selected && <Check size={12} strokeWidth={3} />}
              </span>
            </span>
          )}
        </button>

        <div className="flex min-w-0 flex-1 flex-col px-4 pt-4">
          <div className="relative flex items-start justify-between gap-1">
            <h2 className="min-w-0 pt-px text-base font-bold leading-[22px] tracking-[-0.15px] [overflow-wrap:anywhere]">
              <button type="button" className="text-left" onClick={() => (isSelectionMode ? toggleSelection(glaze.displayId) : onSelect(glaze.parentId, glaze.copyIndex))} tabIndex={-1}>
                {glaze.name}
              </button>
            </h2>
            {!isSelectionMode && (
              <div className="relative -my-2 -mr-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setOpenMenuId(menuOpen ? null : glaze.displayId)}
                  aria-label={`Opciones de ${glaze.name}`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  className="flex h-11 w-10 items-center justify-center rounded-full text-[#737373] hover:bg-[#F2F2F2]"
                >
                  <MoreVertical size={19} strokeWidth={1.7} />
                </button>
                {menuOpen && (
                  <>
                    <button type="button" aria-label="Cerrar opciones" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpenMenuId(null)} />
                    <div role="menu" className="absolute right-1 top-11 z-20 w-44 overflow-hidden rounded-xl border border-[#E6E6E6] bg-[#FDFDFD] py-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
                      <button role="menuitem" type="button" onClick={() => { setOpenMenuId(null); onSelect(glaze.parentId, glaze.copyIndex); }} className="flex h-11 w-full items-center gap-3 px-4 text-left text-sm hover:bg-[#F5F5F5]">
                        <Eye size={17} strokeWidth={1.7} /> Ver ficha
                      </button>
                      <button role="menuitem" type="button" onClick={() => { setOpenMenuId(null); onEdit(glaze.parentId, glaze.copyIndex); }} className="flex h-11 w-full items-center gap-3 px-4 text-left text-sm hover:bg-[#F5F5F5]">
                        <Edit2 size={17} strokeWidth={1.7} /> Editar
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="mt-[3px] flex min-h-6 flex-wrap items-center gap-2">
            <span className="text-xs leading-4 tracking-[0.25px] text-[#737373] tabular-nums">{glaze.code}</span>
            {glaze.isCopy && (
              <span className="rounded-full bg-[#EFE6D8] px-2 py-[3px] text-[11px] leading-4">Copia {Number(glaze.copyIndex) + 1}</span>
            )}
          </div>
          <div className="mb-4 mt-3 flex flex-wrap gap-1.5">
            {glaze.finish && (
              <span className="inline-flex min-h-[26px] items-center gap-1.5 rounded-full bg-[#F5F5F5] px-[9px] py-[5px] text-[11px] leading-4 text-[#6B6B6B]">
                <Tag size={13} strokeWidth={1.7} /> {glaze.finish}
              </span>
            )}
            {glaze.color && (
              <span className="inline-flex min-h-[26px] items-center gap-1.5 rounded-full bg-[#F5F5F5] px-[9px] py-[5px] text-[11px] leading-4 text-[#6B6B6B]">
                <Swatch color={glaze.color} /> {glaze.color}
              </span>
            )}
            {alert && (
              <span className="inline-flex min-h-[26px] items-center gap-1.5 rounded-full bg-[#FCE6E4] px-[9px] py-[5px] text-[11px] font-semibold leading-4 text-[#C5221A]">
                Inventario {glaze.inventoryLevel}%
              </span>
            )}
          </div>
          <div className="mt-auto flex items-center justify-between gap-2.5 border-t border-[#E6E6E6] pb-3.5 pt-3 text-xs leading-4 text-[#737373]">
            <div className="flex min-w-0 items-center gap-[7px]">
              <Initial name={glaze.authorName} />
              <span className="truncate">{glaze.authorName}</span>
            </div>
            <span className="shrink-0 tabular-nums">
              {created ? new Date(created as number).toLocaleDateString('es-ES') : 'Reciente'}
            </span>
          </div>
        </div>
      </motion.article>
    );
  };

  return (
    <div>
      {header}

      <div className="mb-3 flex items-center justify-between gap-3">
        <PillButton
          active={isSelectionMode}
          onClick={() => { setIsSelectionMode(!isSelectionMode); setSelectedIds([]); }}
          aria-pressed={isSelectionMode}
        >
          {isSelectionMode ? <X size={18} strokeWidth={1.7} /> : <CheckSquare size={18} strokeWidth={1.7} />}
          {isSelectionMode ? 'Cancelar' : 'Seleccionar varios'}
        </PillButton>
        <span className="pr-1 text-right text-xs leading-4 text-[#6B6B6B] sm:text-[13px]" aria-live="polite">
          {isSelectionMode
            ? `${selectedIds.length} seleccionada${selectedIds.length === 1 ? '' : 's'}`
            : `${listGlazes.length + (highlightInventoryAlerts ? alertGlazes.length : 0)} ficha${listGlazes.length === 1 ? '' : 's'} visible${listGlazes.length === 1 ? '' : 's'}`}
        </span>
      </div>

      <AnimatePresence initial={false}>
        {filtersOpen && (
          <motion.section
            id="glaze-filters"
            key="filters"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
            aria-label="Filtros"
          >
            <div className="mb-4 grid grid-cols-2 gap-2 rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-3 shadow-[0_4px_12px_rgba(0,0,0,0.035)] md:grid-cols-3 lg:mb-5 xl:grid-cols-6">
              <div className="col-span-full flex min-h-8 items-center justify-between gap-2 pl-1">
                <span className="flex items-center gap-[7px] text-[13px] font-bold">
                  <Filter size={18} strokeWidth={1.7} className="text-[#EE3B2B]" /> Filtros
                </span>
                {hasActiveFilters && (
                  <button type="button" onClick={clearFilters} className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] text-[#C5221A] hover:bg-[#FCE6E4]">
                    <RotateCcw size={13} strokeWidth={2} /> Limpiar
                  </button>
                )}
              </div>
              {showStatusFilter && selectField('Estado', filterStatus, v => setFilterStatus(v as GlazeStatus | ''), [
                { value: 'draft', label: 'Borrador' }, { value: 'pending', label: 'Pendiente' }, { value: 'validated', label: 'Formulado' }, { value: 'published', label: 'Publicado' },
              ])}
              {selectField('Color', filterColor, setFilterColor, opts(FILTER_OPTIONS.colors))}
              {selectField('Acabado', filterFinish, setFilterFinish, opts(FILTER_OPTIONS.finishes))}
              {selectField('Textura', filterTexture, setFilterTexture, opts(FILTER_OPTIONS.textures))}
              {selectField('Uso', filterUsage, setFilterUsage, opts(FILTER_OPTIONS.usages))}
              {selectField('Familia química', filterFamily, setFilterFamily, opts(FILTER_OPTIONS.families))}
              {selectField('Temperatura (Cono)', filterTemperature, setFilterTemperature, ORTON_CONES.map(c => ({ value: c.cone, label: `Cono ${c.cone} · ${c.c150} °C` })), showStatusFilter ? 'col-span-2 md:col-span-1' : undefined)}
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {filteredGlazes.length === 0 ? (
        <div className="rounded-2xl bg-[#FDFDFD] px-6 py-12 text-center">
          <p className="text-sm text-[#6B6B6B]">No hay fichas que coincidan con la búsqueda y los filtros.</p>
          {(hasActiveFilters || searchQuery) && (
            <button
              type="button"
              onClick={() => { clearFilters(); onSearchChange?.(''); }}
              className="mt-4 inline-flex h-11 items-center rounded-full border border-[#E6E6E6] px-5 text-[13px] hover:bg-[#F2F2F2]"
            >
              Quitar filtros y búsqueda
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {highlightInventoryAlerts && (
            <section className="space-y-3" aria-label="Productos en alerta">
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#FCE6E4] px-4 py-3">
                <h3 className="flex items-center gap-2 text-sm font-bold text-[#C5221A]">
                  <AlertTriangle size={17} strokeWidth={1.8} /> Productos en alerta
                </h3>
                <span className="rounded-full bg-[#FDFDFD] px-3 py-1 text-xs font-semibold text-[#C5221A]">
                  {alertGlazes.length} producto{alertGlazes.length === 1 ? '' : 's'}
                </span>
              </div>
              {alertGlazes.length === 0 ? (
                <p className="px-1 text-sm text-[#6B6B6B]">No hay productos en alerta con los filtros actuales.</p>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {sortedAlertGlazes.map((glaze, i) => renderCard(glaze, i, true))}
                </div>
              )}
            </section>
          )}
          <section className="space-y-3">
            {highlightInventoryAlerts && <h3 className="px-1 text-sm font-bold">Resto del inventario</h3>}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {pagedGlazes.map((glaze, i) => renderCard(glaze, i))}
            </div>
            {remainingCount > 0 && (
              <div ref={loadMoreRef} className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount(count => count + PAGE_SIZE)}
                  className="h-11 rounded-full border border-[#E6E6E6] bg-[#FDFDFD] px-6 text-[13px] font-medium hover:bg-[#F2F2F2]"
                >
                  Mostrar más ({remainingCount})
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Barra de acciones de la selección: abajo, al alcance del pulgar */}
      <AnimatePresence>
        {isSelectionMode && (
          <motion.div
            key="selection-bar"
            initial={{ y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 80, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-x-0 bottom-0 z-40 border-t border-[#E6E6E6] bg-[#FDFDFD] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-6px_20px_rgba(0,0,0,0.06)] lg:inset-x-auto lg:bottom-6 lg:left-1/2 lg:-translate-x-1/2 lg:rounded-full lg:border lg:px-3 lg:pb-3"
          >
            <div className="mx-auto flex max-w-md items-center gap-2 lg:max-w-none">
              <button
                type="button"
                onClick={() => setSelectedIds(selectedIds.length === filteredGlazes.length ? [] : filteredGlazes.map(g => g.displayId))}
                className="h-11 shrink-0 rounded-full px-3 text-[13px] font-medium hover:bg-[#F2F2F2]"
              >
                {selectedIds.length === filteredGlazes.length && filteredGlazes.length > 0 ? 'Ninguna' : 'Todas'}
              </button>
              {isAdmin ? (
                <>
                  <button
                    type="button"
                    onClick={handleBulkExport}
                    disabled={isExporting || selectedIds.length === 0}
                    className="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-[#1A1A1A] px-4 text-[13px] font-semibold text-white disabled:opacity-40"
                  >
                    {isExporting ? <Loader2 size={17} className="animate-spin" /> : <Download size={17} strokeWidth={1.8} />}
                    <span className="truncate">{isExporting ? 'Descargando…' : `PDF (${selectedIds.length})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    disabled={isDeleting || selectedIds.length === 0}
                    aria-label={`Eliminar ${selectedIds.length} fichas`}
                    className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-[#FCE6E4] px-4 text-[13px] font-semibold text-[#C5221A] disabled:opacity-40"
                  >
                    {isDeleting ? <Loader2 size={17} className="animate-spin" /> : <Trash2 size={17} strokeWidth={1.8} />}
                    <span className="hidden sm:inline">Eliminar</span>
                  </button>
                </>
              ) : (
                <span className="flex-1 text-center text-xs text-[#6B6B6B]">Solo un administrador puede exportar o eliminar.</span>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
