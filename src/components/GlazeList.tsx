import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { glazeRepo, toMillis, type GlazeRepoError } from '../lib/glazesRepo';
import { Glaze, GlazeStatus, UserProfile } from '../types';
import { STATUS_LABELS, ORTON_CONES, matchesOrtonCone } from '../constants';
import { motion, AnimatePresence } from 'motion/react';
import { Edit2, Eye, MoreVertical, Tag, FileDown, CheckSquare, Square, Download, X, Check, Loader2, Filter, RotateCcw, Trash2, Search } from 'lucide-react';
import { cn, matchesSearch } from '../lib/utils';

const FILTER_OPTIONS = {
  colors: ['Blanco', 'Negro', 'Azul', 'Rojo', 'Amarillo', 'Verde', 'Naranja', 'Morado', 'Marrón', 'Gris', 'Transparente'],
  finishes: ['Brillante', 'Mate', 'Satinado', 'Metálico', 'Opaco', 'Translúcido', 'Transparente', 'Cristalino', 'Texturizado'],
  textures: ['Liso', 'Sedoso', 'Rugoso', 'Arenoso', 'Moteado', 'Craquelado', 'Lava / volcánico', 'Piel de naranja', 'Escurrido controlado'],
  usages: ['Apto para vajilla / food safe', 'Decorativo']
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
  searchQuery?: string;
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

const STATUS_BADGE_STYLES: Record<GlazeStatus, string> = {
  draft: 'bg-gray-900/80 text-white',
  pending: 'bg-amber-500/90 text-white',
  validated: 'bg-emerald-600/90 text-white',
  published: 'bg-emerald-700/90 text-white',
  archived: 'bg-red-600/90 text-white'
};

const isPublishedStatus = (status: GlazeStatus) => status === 'published';

const getSortableDate = toMillis;

/** Fichas pintadas de golpe. El resto aparece al acercarse al final de la
 * lista: con 140+ fichas y fotos incrustadas, pintarlas todas bloqueaba el
 * móvil varios segundos al abrir el repositorio. */
const PAGE_SIZE = 24;

export default function GlazeList({
  searchQuery = '',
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
  const [localSearch, setLocalSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<GlazeStatus | ''>('');
  const [showMobileFilters, setShowMobileFilters] = useState(false);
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
  }, [searchQuery, JSON.stringify(activeFilters), filterColor, filterFinish, filterTexture, filterUsage, filterTemperature, localSearch, filterStatus]);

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

  const activeLocalFilterCount = [filterColor, filterFinish, filterTexture, filterUsage, filterTemperature, localSearch, filterStatus].filter(Boolean).length;
  const hasActiveFilters = filterColor || filterFinish || filterTexture || filterUsage || filterTemperature || localSearch || filterStatus;

  const clearFilters = () => {
    setFilterColor('');
    setFilterFinish('');
    setFilterTexture('');
    setFilterUsage('');
    setFilterTemperature('');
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

  if (loading) {
    return <div className="flex justify-center py-20 text-[#636E72]">Cargando repositorio...</div>;
  }

  if (loadError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm font-medium text-red-700">
        No se pudo cargar el repositorio: {loadError}
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 sm:gap-4">
          <button 
            onClick={() => {
              setIsSelectionMode(!isSelectionMode);
              setSelectedIds([]);
            }}
            className={cn(
              "flex min-h-10 items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-all",
              isSelectionMode ? "bg-[#2D3436] text-white" : "border border-[#E4E4E2] text-[#636E72] hover:bg-white"
            )}
          >
            {isSelectionMode ? <X size={18} /> : <CheckSquare size={18} />}
            {isSelectionMode ? 'Cancelar Selección' : 'Seleccionar Varios'}
          </button>
          <button
            type="button"
            onClick={() => setShowMobileFilters(prev => !prev)}
            aria-expanded={showMobileFilters}
            className={cn(
              "flex min-h-10 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition-all md:hidden",
              showMobileFilters || hasActiveFilters ? "border-[#2D3436] text-[#2D3436]" : "border-[#E4E4E2] text-[#636E72]"
            )}
          >
            <Filter size={16} />
            {showMobileFilters ? 'Ocultar filtros' : 'Filtrar'}
            {activeLocalFilterCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2D3436] px-1 text-[10px] font-bold text-white">
                {activeLocalFilterCount}
              </span>
            )}
          </button>
          
          <AnimatePresence>
            {isSelectionMode && selectedIds.length > 0 && profile?.role === 'admin' && (
              <motion.button
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                onClick={handleBulkExport}
                disabled={isExporting}
                className="flex min-h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-70"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Descargando...
                  </>
                ) : (
                  <>
                    <Download size={18} />
                    Exportar PDF ({selectedIds.length})
                  </>
                )}
              </motion.button>
            )}
            {isSelectionMode && selectedIds.length > 0 && profile?.role === 'admin' && (
              <motion.button
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                onClick={handleBulkDelete}
                disabled={isDeleting}
                className="flex min-h-10 items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-70"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Eliminando...
                  </>
                ) : (
                  <>
                    <Trash2 size={18} />
                    Eliminar ({selectedIds.length})
                  </>
                )}
              </motion.button>
            )}
          </AnimatePresence>
        </div>
        
        {isSelectionMode && (
          <div className="flex gap-3">
            <button 
              onClick={() => setSelectedIds(filteredGlazes.map(g => g.displayId))}
              className="min-h-10 text-xs font-bold uppercase tracking-widest text-[#8a168a] hover:text-[#2D3436]"
            >
              Seleccionar Todos
            </button>
            <button 
              onClick={() => setSelectedIds([])}
              className="min-h-10 text-xs font-bold uppercase tracking-widest text-[#8a168a] hover:text-[#2D3436]"
            >
              Deseleccionar
            </button>
          </div>
        )}
      </div>

      <div className={cn(
        "rounded-2xl border border-[#E4E4E2] bg-white p-3 sm:p-4 md:flex md:flex-wrap md:items-center md:gap-3",
        showMobileFilters ? "grid grid-cols-2 gap-2" : "hidden"
      )}>
        <div className="col-span-2 flex items-center gap-2 text-[#8a168a]">
          <Filter size={16} />
          <span className="text-[11px] font-bold uppercase tracking-widest">Filtros</span>
        </div>
        {showStatusFilter && (
          <>
            <div className="relative col-span-2">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#98A2AD]" />
              <input
                type="text"
                value={localSearch}
                onChange={e => setLocalSearch(e.target.value)}
                placeholder="Buscar por nombre o código..."
                className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] py-2.5 pl-9 pr-3 text-xs font-medium md:w-56 md:py-2 outline-none transition focus:border-[#2D3436] focus:bg-white"
              />
            </div>
            <select
              value={filterStatus}
              onChange={e => setFilterStatus(e.target.value as GlazeStatus | '')}
              className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
            >
              <option value="">Estado</option>
              <option value="draft">Borrador</option>
              <option value="pending">Pendiente</option>
              <option value="validated">Formulado</option>
              <option value="published">Publicado</option>
            </select>
          </>
        )}
        <select
          value={filterColor}
          onChange={e => setFilterColor(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
        >
          <option value="">Color</option>
          {FILTER_OPTIONS.colors.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select
          value={filterFinish}
          onChange={e => setFilterFinish(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
        >
          <option value="">Acabado</option>
          {FILTER_OPTIONS.finishes.map(f => <option key={f} value={f}>{f}</option>)}
        </select>
        <select
          value={filterTexture}
          onChange={e => setFilterTexture(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
        >
          <option value="">Textura</option>
          {FILTER_OPTIONS.textures.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select
          value={filterUsage}
          onChange={e => setFilterUsage(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
        >
          <option value="">Uso</option>
          {FILTER_OPTIONS.usages.map(u => <option key={u} value={u}>{u}</option>)}
        </select>
        <select
          value={filterTemperature}
          onChange={e => setFilterTemperature(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-xs font-medium outline-none focus:border-[#2D3436] focus:bg-white md:w-auto md:py-2"
        >
          <option value="">Temperatura (Cono)</option>
          {ORTON_CONES.map(c => <option key={c.cone} value={c.cone}>Cono {c.cone} · {c.c150}°C</option>)}
        </select>
        {hasActiveFilters && (
          <button
            onClick={clearFilters}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-600 hover:bg-red-100 md:py-2"
          >
            <RotateCcw size={12} />
            Limpiar
          </button>
        )}
        {hasActiveFilters && (
          <span className="col-span-2 text-[11px] font-medium text-[#636E72] md:ml-auto">
            {filteredGlazes.length} resultado{filteredGlazes.length === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {filteredGlazes.length === 0 ? (
        <div className="col-span-full py-20 text-center text-[#636E72]">
          <p>No se encontraron esmaltes que coincidan con la búsqueda y filtros.</p>
        </div>
      ) : (
        <>
          {highlightInventoryAlerts && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-red-100 bg-red-50/80 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold uppercase tracking-wider text-red-700">Productos en Alerta</h3>
                  <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-red-700">
                    {alertGlazes.length} producto{alertGlazes.length === 1 ? '' : 's'}
                  </span>
                </div>
                {alertGlazes.length === 0 && (
                  <p className="mt-3 text-sm text-red-700">No hay productos en alerta con los filtros actuales.</p>
                )}
              </div>
              {alertGlazes.length > 0 && (
                <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 xl:grid-cols-3">
                  {sortedAlertGlazes.map((glaze, i) => (
                    <div key={glaze.displayId} className="rounded-[24px] ring-1 ring-red-100">
                      <motion.div
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ delay: Math.min(i, 8) * 0.04 }}
                        onClick={() => (isSelectionMode ? toggleSelection(glaze.displayId) : onSelect(glaze.parentId, glaze.copyIndex))}
                        className={cn(
                          "group relative cursor-pointer overflow-hidden rounded-[24px] bg-white shadow-sm transition-all hover:shadow-md",
                          isSelectionMode && "cursor-pointer ring-2 transition-all",
                          isSelectionMode && selectedIds.includes(glaze.displayId) ? "ring-[#2D3436]" : "ring-transparent"
                        )}
                      >
                        {isSelectionMode && (
                          <div className="absolute left-4 top-4 z-10">
                            {selectedIds.includes(glaze.displayId) ? (
                              <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#2D3436] text-white shadow-lg">
                                <Check size={14} />
                              </div>
                            ) : (
                              <div className="h-6 w-6 rounded-full border-2 border-white/50 bg-black/20 backdrop-blur-md" />
                            )}
                          </div>
                        )}
                        <div className="relative aspect-[4/3] overflow-hidden">
                          <img
                            src={glaze.mainImage || `https://picsum.photos/seed/${glaze.displayId}/400/300`}
                            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110"
                            alt={glaze.name}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100" />
                          <span className={cn("absolute left-3 top-3 rounded-md px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider shadow-lg backdrop-blur-sm", STATUS_BADGE_STYLES[glaze.status])}>
                            {STATUS_LABELS[glaze.status]}
                          </span>
                          {!isSelectionMode && (
                            <div className="absolute bottom-4 left-4 right-4 flex translate-y-4 items-center justify-between opacity-0 transition-all group-hover:translate-y-0 group-hover:opacity-100 [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100">
                              <div className="flex gap-2">
                                <button onClick={(e) => { e.stopPropagation(); onSelect(glaze.parentId, glaze.copyIndex); }} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md hover:bg-white/40">
                                  <Eye size={18} />
                                </button>
                                <button onClick={(e) => { e.stopPropagation(); onEdit(glaze.parentId, glaze.copyIndex); }} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md hover:bg-white/40">
                                  <Edit2 size={18} />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="p-4 sm:p-6">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h4 className="break-words text-lg font-semibold tracking-tight">{glaze.name}</h4>
                              <p className="text-xs font-medium text-[#8a168a] uppercase tracking-widest mt-0.5">{glaze.code}</p>
                              {glaze.isCopy && (
                                <span className="mt-2 inline-flex rounded-full bg-[#8a168a]/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">
                                  Copia {Number(glaze.copyIndex) + 1}
                                </span>
                              )}
                            </div>
                            {!isSelectionMode && (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-[#F7F7F5] [@media(hover:none)]:hidden">
                                <MoreVertical size={16} className="text-[#8a168a]" />
                              </div>
                            )}
                          </div>
                          <div className="mt-4 flex flex-wrap gap-2">
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F2] px-2.5 py-1 text-[10px] font-medium text-[#636E72]">
                              <Tag size={10} /> {glaze.finish}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F2] px-2.5 py-1 text-[10px] font-medium text-[#636E72]">
                              <div className="h-2 w-2 rounded-full bg-blue-400" /> {glaze.color}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-[10px] font-semibold text-red-700">
                              Inventario {glaze.inventoryLevel}%
                            </span>
                          </div>
                          <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#F4F4F2] pt-4 sm:mt-6">
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="h-6 w-6 shrink-0 rounded-full bg-[#E4E4E2]" />
                              <span className="truncate text-[11px] font-medium text-[#636E72]">{glaze.authorName}</span>
                            </div>
                            <span className="shrink-0 text-[11px] text-[#8a168a]">
                              {toMillis(glaze.createdAt)
                                ? new Date(toMillis(glaze.createdAt) as number).toLocaleDateString()
                                : 'Reciente'}
                            </span>
                          </div>
                        </div>
                      </motion.div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="space-y-3">
            {highlightInventoryAlerts && (
              <h3 className="text-sm font-semibold uppercase tracking-wider text-[#636E72]">Resto del Inventario</h3>
            )}
            <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 xl:grid-cols-3">
              {pagedGlazes.map((glaze, i) => (
          <motion.div
            key={glaze.displayId}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: Math.min(i, 8) * 0.04 }}
            onClick={() => (isSelectionMode ? toggleSelection(glaze.displayId) : onSelect(glaze.parentId, glaze.copyIndex))}
            className={cn(
              "group relative cursor-pointer overflow-hidden rounded-[24px] bg-white shadow-sm transition-all hover:shadow-md",
              isSelectionMode && "cursor-pointer ring-2 transition-all",
              isSelectionMode && selectedIds.includes(glaze.displayId) ? "ring-[#2D3436]" : "ring-transparent"
            )}
          >
            {isSelectionMode && (
              <div className="absolute left-4 top-4 z-10">
                {selectedIds.includes(glaze.displayId) ? (
                  <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#2D3436] text-white shadow-lg">
                    <Check size={14} />
                  </div>
                ) : (
                  <div className="h-6 w-6 rounded-full border-2 border-white/50 bg-black/20 backdrop-blur-md" />
                )}
              </div>
            )}
            
            <div className="relative aspect-[4/3] overflow-hidden">
              <img 
                src={glaze.mainImage || `https://picsum.photos/seed/${glaze.displayId}/400/300`} 
                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-110" 
                alt={glaze.name} 
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100" />
              <span className={cn("absolute left-3 top-3 rounded-md px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider shadow-lg backdrop-blur-sm", STATUS_BADGE_STYLES[glaze.status])}>
                {STATUS_LABELS[glaze.status]}
              </span>
              
              {!isSelectionMode && (
                <div className="absolute bottom-4 left-4 right-4 flex translate-y-4 items-center justify-between opacity-0 transition-all group-hover:translate-y-0 group-hover:opacity-100 [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100">
                  <div className="flex gap-2">
                    <button 
                      onClick={(e) => { e.stopPropagation(); onSelect(glaze.parentId, glaze.copyIndex); }}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md hover:bg-white/40"
                    >
                      <Eye size={18} />
                    </button>
                    <button 
                      onClick={(e) => { e.stopPropagation(); onEdit(glaze.parentId, glaze.copyIndex); }}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md hover:bg-white/40"
                    >
                      <Edit2 size={18} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 sm:p-6">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="break-words text-lg font-semibold tracking-tight">{glaze.name}</h4>
                  <p className="text-xs font-medium text-[#8a168a] uppercase tracking-widest mt-0.5">{glaze.code}</p>
                  {glaze.isCopy && (
                    <span className="mt-2 inline-flex rounded-full bg-[#8a168a]/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">
                      Copia {Number(glaze.copyIndex) + 1}
                    </span>
                  )}
                </div>
                {!isSelectionMode && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-[#F7F7F5] [@media(hover:none)]:hidden">
                    <MoreVertical size={16} className="text-[#8a168a]" />
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F2] px-2.5 py-1 text-[10px] font-medium text-[#636E72]">
                  <Tag size={10} /> {glaze.finish}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F2] px-2.5 py-1 text-[10px] font-medium text-[#636E72]">
                  <div className="h-2 w-2 rounded-full bg-blue-400" /> {glaze.color}
                </span>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#F4F4F2] pt-4 sm:mt-6">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="h-6 w-6 shrink-0 rounded-full bg-[#E4E4E2]" />
                  <span className="truncate text-[11px] font-medium text-[#636E72]">{glaze.authorName}</span>
                </div>
                <span className="shrink-0 text-[11px] text-[#8a168a]">
                  {toMillis(glaze.createdAt)
                    ? new Date(toMillis(glaze.createdAt) as number).toLocaleDateString()
                    : 'Reciente'}
                </span>
              </div>
            </div>
          </motion.div>
              ))}
            </div>
            {remainingCount > 0 && (
              <div ref={loadMoreRef} className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount(count => count + PAGE_SIZE)}
                  className="min-h-11 rounded-xl border border-[#E4E4E2] bg-white px-6 py-2.5 text-sm font-medium text-[#2D3436] hover:bg-[#F7F7F5]"
                >
                  Mostrar más ({remainingCount})
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
