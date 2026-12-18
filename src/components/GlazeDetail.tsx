import { useState, useEffect } from 'react';
import { subscribeGlaze, commentsRepo, toMillis, type GlazeRepoError } from '../lib/glazesRepo';
import { Comment, Glaze, UserProfile } from '../types';
import { STATUS_LABELS } from '../constants';
import { motion } from 'motion/react';
import GlazeTechSections from './GlazeTechSections';
import { ArrowLeft, Edit2, Share2, Printer, MessageSquare, User, Calendar, Tag, Thermometer, FlaskConical, Download, Loader2, Send } from 'lucide-react';
import { cn } from '../lib/utils';
import { StatusPill, Initial } from './ui';

interface GlazeDetailProps {
  id: string;
  initialCopyIndex?: number | null;
  profile?: UserProfile | null;
  onEdit: (copyIndex?: number | null) => void;
  onBack: () => void;
}

export default function GlazeDetail({ id, initialCopyIndex = null, profile = null, onEdit, onBack }: GlazeDetailProps) {
  const [glaze, setGlaze] = useState<Glaze | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [activeImage, setActiveImage] = useState<string | null>(null);
  const [activeCopyIndex, setActiveCopyIndex] = useState(-1);

  useEffect(() => {
    const onError = (error: GlazeRepoError) => {
      console.error('Error cargando la ficha:', error);
      setLoadError(error.message);
      setLoading(false);
    };
    const unsubscribeGlaze = subscribeGlaze(
      id,
      (nextGlaze) => {
        if (nextGlaze) {
          setGlaze(nextGlaze);
          setLoadError('');
        } else {
          setLoadError('No se ha encontrado la ficha. Puede que se haya eliminado.');
        }
        setLoading(false);
      },
      onError,
    );
    const unsubscribeComments = commentsRepo.subscribe(
      id,
      (items) => setComments(items),
      error => console.error('Error cargando los comentarios:', error),
    );

    return () => {
      unsubscribeGlaze();
      unsubscribeComments();
    };
  }, [id]);

  useEffect(() => {
    setActiveCopyIndex(initialCopyIndex ?? -1);
    setActiveImage(null);
  }, [id, initialCopyIndex]);

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = newComment.trim();
    if (!text) return;
    try {
      await commentsRepo.add(id, text);
      setNewComment('');
    } catch (error) {
      console.error('Error adding comment:', error);
      alert(error instanceof Error ? error.message : 'No se pudo añadir el comentario.');
    }
  };

  const handleExportPDF = async () => {
    if (!glaze) return;
    setIsExporting(true);
    try {
      // Exporta la entidad visible (original o copia activa) para que el PDF
      // refleje exactamente la información de la ficha que se está consultando,
      // incluidas todas sus secciones técnicas.
      const { generateGlazePDF } = await import('../lib/pdfUtils');
      await generateGlazePDF(techGlaze);
    } catch (error) {
      console.error('Error exporting PDF:', error);
    } finally {
      setIsExporting(false);
    }
  };

  if (loading) return <div className="py-20 text-center text-[#6B6B6B]">Cargando ficha técnica...</div>;
  if (!glaze) return <div className="py-20 text-center text-[#6B6B6B]">{loadError || 'Ficha no encontrada.'}</div>;
  const activeCopy = activeCopyIndex >= 0 ? glaze.copies?.[activeCopyIndex] : null;
  const visibleGlaze = activeCopy || glaze;
  // Las secciones técnicas se muestran/exportan desde la entidad visible (copia activa
  // u original). Para no perder información en copias antiguas sin módulos técnicos,
  // se completa cada sección con la del original cuando la copia no la define.
  const techGlaze: Glaze = {
    ...visibleGlaze,
    techSpecs: visibleGlaze.techSpecs || glaze.techSpecs,
    preparation: visibleGlaze.preparation || glaze.preparation,
    firingCurve: visibleGlaze.firingCurve || glaze.firingCurve,
    analysis: visibleGlaze.analysis || glaze.analysis,
    application: visibleGlaze.application || glaze.application,
    safety: visibleGlaze.safety || glaze.safety,
  };
  const visibleImages = [visibleGlaze.mainImage, ...(visibleGlaze.gallery || [])].filter(Boolean);
  const isRepositoryStatus = visibleGlaze.status === 'validated' || visibleGlaze.status === 'published';
  const showCopySelector = (glaze.copies?.length || 0) > 0;

  const handleShare = async () => {
    const text = `${visibleGlaze.name} · ${visibleGlaze.code}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: visibleGlaze.name, text });
      } else {
        await navigator.clipboard.writeText(text);
        alert('Nombre y código copiados al portapapeles.');
      }
    } catch {
      // El usuario canceló el diálogo de compartir.
    }
  };

  const recipeTotal = visibleGlaze.recipe.base.reduce((acc, i) => acc + i.amount, 0);
  const createdMs = toMillis(visibleGlaze.createdAt);
  const facts: { label: string; value: string; icon?: typeof Thermometer }[] = [
    { label: 'Color', value: visibleGlaze.color || '—' },
    { label: 'Acabado', value: visibleGlaze.finish || '—' },
    { label: 'Textura', value: visibleGlaze.texture || '—' },
    { label: 'Uso', value: visibleGlaze.usage && visibleGlaze.usage.length > 0 ? visibleGlaze.usage.join(', ') : 'No especificado' },
    { label: 'Temperatura', value: visibleGlaze.temperature ? `${visibleGlaze.temperature}${/^\d+$/.test(visibleGlaze.temperature) ? ' °C' : ''}` : 'No especificada', icon: Thermometer },
    { label: 'Atmósfera', value: visibleGlaze.atmosphere || 'Oxidación', icon: FlaskConical },
    { label: 'Pasta', value: visibleGlaze.clayBody || 'Gres / Porcelana', icon: Tag },
    { label: 'Autor', value: visibleGlaze.authorName || '—', icon: User },
    { label: 'Creado', value: createdMs ? new Date(createdMs as number).toLocaleDateString('es-ES') : 'Reciente', icon: Calendar },
  ];

  const cardClass = 'rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6';
  const iconButton = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#E6E6E6] bg-[#FDFDFD] text-[#1A1A1A] hover:bg-[#F2F2F2] disabled:opacity-60';

  const recipeTable = (title: string, items: { material: string; amount: number }[], total?: number) => (
    <div>
      <h3 className="mb-1 text-[13px] font-semibold text-[#6B6B6B]">{title}</h3>
      {items.length === 0 ? (
        <p className="py-3 text-sm text-[#737373]">Sin materiales.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="sr-only"><tr><th>Material</th><th>Cantidad</th></tr></thead>
          <tbody className="divide-y divide-[#EFEFEF]">
            {items.map((item, i) => (
              <tr key={i}>
                <td className="py-2.5 pr-3 [overflow-wrap:anywhere]">{item.material}</td>
                <td className="whitespace-nowrap py-2.5 text-right font-semibold tabular-nums">{item.amount.toFixed(1)}</td>
              </tr>
            ))}
            {total !== undefined && (
              <tr className="border-t-2 border-[#1A1A1A]">
                <td className="pt-3 font-bold">Total base</td>
                <td className="pt-3 text-right font-bold tabular-nums">{total.toFixed(1)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );

  // En móvil la fórmula es lo primero que se consulta en el taller: los
  // comentarios bajan después de la receta y las observaciones.
  const commentsSection = (
    <section className={cardClass} aria-labelledby="comments-title">
      <h2 id="comments-title" className="flex items-center gap-2 text-base font-bold tracking-[-0.15px]">
        <MessageSquare size={18} strokeWidth={1.7} className="text-[#EE3B2B]" />
        Comentarios internos
        {comments.length > 0 && <span className="text-sm font-normal text-[#737373]">{comments.length}</span>}
      </h2>
      <div className="mt-4 max-h-[320px] space-y-3 overflow-y-auto">
        {comments.map((comment) => (
          <div key={comment.id} className="flex gap-2.5">
            <Initial name={comment.authorName} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[13px] font-semibold">{comment.authorName}</span>
                <span className="shrink-0 text-[11px] text-[#737373] tabular-nums">
                  {toMillis(comment.createdAt)
                    ? new Date(toMillis(comment.createdAt) as number).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : 'Ahora'}
                </span>
              </div>
              <p className="mt-1 rounded-2xl rounded-tl-md bg-[#F5F5F5] px-3 py-2.5 text-[13px] leading-[18px]">{comment.text}</p>
            </div>
          </div>
        ))}
        {comments.length === 0 && <p className="py-2 text-sm text-[#737373]">Aún no hay comentarios.</p>}
      </div>
      <form onSubmit={handleAddComment} className="mt-4 flex items-center gap-2">
        <input
          value={newComment}
          onChange={e => setNewComment(e.target.value)}
          placeholder="Escribe un comentario..."
          aria-label="Nuevo comentario"
          className="h-11 min-w-0 flex-1 rounded-full border border-[#E6E6E6] bg-[#F5F5F5] px-4 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
        />
        <button type="submit" disabled={!newComment.trim()} aria-label="Enviar comentario" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1A1A1A] text-white hover:bg-black disabled:opacity-30">
          <Send size={17} strokeWidth={1.8} />
        </button>
      </form>
    </section>
  );

  return (
    <div className="space-y-4 lg:space-y-6">
      <div className="flex items-center justify-between gap-2">
        <button onClick={onBack} className="-ml-1 flex h-11 items-center gap-2 rounded-full pl-1 pr-3 text-sm font-medium hover:bg-[#EAEAEA]">
          <ArrowLeft size={20} strokeWidth={1.7} />
          Volver
        </button>
        <div className="flex items-center gap-2">
          <button type="button" onClick={handleShare} className={iconButton} aria-label="Compartir" title="Compartir">
            <Share2 size={18} strokeWidth={1.7} />
          </button>
          {profile?.role === 'admin' && (
            <button type="button" onClick={() => window.print()} className={cn(iconButton, 'max-sm:hidden')} aria-label="Imprimir" title="Imprimir">
              <Printer size={18} strokeWidth={1.7} />
            </button>
          )}
          {profile?.role === 'admin' && (
            <button type="button" onClick={handleExportPDF} disabled={isExporting} className={cn(iconButton, 'w-auto gap-2 px-4 text-[13px] font-medium')} title="Exportar PDF">
              {isExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download size={18} strokeWidth={1.7} />}
              PDF
            </button>
          )}
          <button onClick={() => onEdit(activeCopyIndex >= 0 ? activeCopyIndex : null)} className="hidden h-11 items-center gap-2 rounded-full bg-[#1A1A1A] px-5 text-[13px] font-semibold text-white hover:bg-black lg:flex">
            <Edit2 size={17} strokeWidth={1.8} />
            Editar ficha
          </button>
        </div>
      </div>

      {showCopySelector && (
        <div className="-mx-3 overflow-x-auto px-3 [scrollbar-width:none] lg:mx-0 lg:px-0" role="tablist" aria-label="Versiones de la ficha">
          <div className="inline-flex gap-1 rounded-full bg-[#EAEAEA] p-1">
            {[-1, ...(glaze.copies || []).map((_, i) => i)].map((index) => {
              const active = activeCopyIndex === index;
              return (
                <button
                  key={index}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => { setActiveCopyIndex(index); setActiveImage(null); }}
                  className={cn(
                    'h-9 whitespace-nowrap rounded-full px-4 text-[13px] transition-colors',
                    active ? 'bg-[#FDFDFD] font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.1)]' : 'text-[#6B6B6B] hover:text-[#1A1A1A]',
                  )}
                >
                  {index === -1 ? 'Original' : `Copia ${index + 1}`}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(340px,520px)_1fr] lg:gap-6">
        <div className="overflow-hidden rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:self-start">
          <div className="relative bg-[#EFE6D8]">
            {(activeImage || visibleGlaze.mainImage) ? (
              <img
                src={activeImage || visibleGlaze.mainImage}
                className="aspect-[4/3] w-full object-cover lg:aspect-[4/5]"
                alt={visibleGlaze.name}
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="flex aspect-[4/3] items-center justify-center text-sm text-[#6B6B6B]">Sin foto</div>
            )}
            <StatusPill status={visibleGlaze.status} label={STATUS_LABELS[visibleGlaze.status]} className="absolute left-3 top-3" />
          </div>
          {visibleImages.length > 1 && (
            <div className="flex gap-2 overflow-x-auto p-3 [scrollbar-width:none]">
              {visibleImages.map((img, idx) => {
                const current = (activeImage || visibleGlaze.mainImage) === img;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActiveImage(img as string)}
                    aria-label={`Ver foto ${idx + 1}`}
                    aria-pressed={current}
                    className={cn('h-14 w-14 shrink-0 overflow-hidden rounded-xl border-2 transition-opacity', current ? 'border-[#1A1A1A]' : 'border-transparent opacity-60 hover:opacity-100')}
                  >
                    <img src={img as string} className="h-full w-full object-cover" alt="" referrerPolicy="no-referrer" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-4 lg:space-y-6">
          <section className={cardClass}>
            <h1 className="text-2xl font-bold leading-[30px] tracking-[-0.5px] [overflow-wrap:anywhere] lg:text-[28px] lg:leading-[34px]">{visibleGlaze.name}</h1>
            <p className="mt-1 text-[13px] tracking-[0.25px] text-[#737373] tabular-nums">{visibleGlaze.code}</p>
            <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#EFEFEF] bg-[#EFEFEF] md:grid-cols-3">
              {facts.map(({ label, value, icon: Icon }) => (
                <div key={label} className="bg-[#FDFDFD] px-3 py-2.5 [&:last-child:nth-child(odd)]:col-span-2 md:[&:last-child:nth-child(odd)]:col-span-1">
                  <dt className="flex items-center gap-1.5 text-xs text-[#737373]">
                    {Icon && <Icon size={12} strokeWidth={1.8} className="text-[#EE3B2B]" />}
                    {label}
                  </dt>
                  <dd className="mt-0.5 text-sm font-medium [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <div className="hidden lg:block">{commentsSection}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
        <section className={cardClass} aria-labelledby="recipe-title">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="recipe-title" className="text-base font-bold tracking-[-0.15px]">Fórmula técnica</h2>
            <span className="text-[13px] text-[#737373] tabular-nums">Base {Math.round((visibleGlaze.recipe.totalBase || 0) * 100) / 100} g</span>
          </div>
          <div className="mt-3 space-y-5">
            {recipeTable('Composición base', visibleGlaze.recipe.base, recipeTotal)}
            {recipeTable('Adicionales', visibleGlaze.recipe.additional)}
          </div>
        </section>

        <section className={cardClass} aria-labelledby="obs-title">
          <h2 id="obs-title" className="text-base font-bold tracking-[-0.15px]">Observaciones de laboratorio</h2>
          <div className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-[#4A4A4A]">
            {visibleGlaze.observations || 'Sin observaciones adicionales registradas.'}
          </div>
        </section>
      </div>

      <div className="lg:hidden">{commentsSection}</div>

      <GlazeTechSections glaze={techGlaze} />

      {/* Acción principal al alcance del pulgar en móvil */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E6E6E6] bg-[#FDFDFD]/95 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-md lg:hidden">
        <button
          onClick={() => onEdit(activeCopyIndex >= 0 ? activeCopyIndex : null)}
          className="mx-auto flex h-12 w-full max-w-md items-center justify-center gap-2 rounded-full bg-[#1A1A1A] text-sm font-semibold text-white active:bg-black"
        >
          <Edit2 size={17} strokeWidth={1.8} />
          Editar ficha{activeCopyIndex >= 0 ? ` (copia ${activeCopyIndex + 1})` : ''}
        </button>
      </div>
      <div className="h-16 lg:hidden" aria-hidden="true" />
    </div>
  );
}
