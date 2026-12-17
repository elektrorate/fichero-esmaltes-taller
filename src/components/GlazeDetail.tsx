import { useState, useEffect } from 'react';
import { subscribeGlaze, commentsRepo, toMillis, type GlazeRepoError } from '../lib/glazesRepo';
import { Comment, Glaze, UserProfile } from '../types';
import { STATUS_LABELS } from '../constants';
import { motion } from 'motion/react';
import GlazeTechSections from './GlazeTechSections';
import { ArrowLeft, Edit2, Share2, Printer, MessageSquare, User, Calendar, Tag, Thermometer, FlaskConical, Download, Loader2 } from 'lucide-react';
import { cn } from '../lib/utils';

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

  if (loading) return <div className="py-20 text-center text-[#636E72]">Cargando ficha técnica...</div>;
  if (!glaze) return <div className="py-20 text-center text-[#636E72]">{loadError || 'Ficha no encontrada.'}</div>;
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

  // En móvil la fórmula es lo primero que se consulta en el taller: los
  // comentarios bajan después de la receta y las observaciones.
  const commentsSection = (
          <div className="rounded-[24px] bg-white p-5 shadow-sm space-y-6 sm:rounded-[32px] sm:p-8">
            <div className="flex items-center gap-2">
              <MessageSquare size={18} className="text-[#2D3436]" />
              <h4 className="text-sm font-bold uppercase tracking-widest">Comentarios Internos</h4>
            </div>
            
            <div className="max-h-[300px] overflow-y-auto space-y-4 pr-2">
              {comments.map((comment) => (
                <div key={comment.id} className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-[#2D3436]">{comment.authorName}</span>
                    <span className="text-[9px] text-[#8a168a]">
                      {toMillis(comment.createdAt)
                        ? new Date(toMillis(comment.createdAt) as number).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        : 'Ahora'}
                    </span>
                  </div>
                  <p className="rounded-2xl bg-[#F7F7F5] p-3 text-xs text-[#636E72]">{comment.text}</p>
                </div>
              ))}
              {comments.length === 0 && (
                <p className="py-4 text-center text-xs text-[#8a168a]">No hay comentarios aún.</p>
              )}
            </div>

            <form onSubmit={handleAddComment} className="relative">
              <input 
                value={newComment}
                onChange={e => setNewComment(e.target.value)}
                placeholder="Escribe un comentario..."
                className="w-full rounded-2xl border border-[#E4E4E2] bg-[#F7F7F5] px-4 py-3 pr-14 text-xs outline-none focus:border-[#2D3436] focus:bg-white"
              />
              <button type="submit" aria-label="Enviar comentario" className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl bg-[#2D3436] text-white hover:bg-black">
                <ChevronRight size={16} />
              </button>
            </form>
          </div>
  );

  return (
    <div className="space-y-4 sm:space-y-8">
      <div className="flex flex-col gap-3 sm:gap-4 xl:flex-row xl:items-center xl:justify-between">
        <button onClick={onBack} className="-ml-1 flex min-h-10 w-fit items-center gap-2 px-1 text-sm font-medium text-[#636E72] hover:text-[#2D3436]">
          <ArrowLeft size={18} />
          Volver al repositorio
        </button>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {showCopySelector && (
            <div className="grid w-full grid-cols-4 items-center gap-1 rounded-2xl border border-[#E4E4E2] bg-white p-1.5 shadow-sm sm:flex sm:w-auto sm:flex-wrap sm:gap-2 sm:p-2">
              <button
                type="button"
                onClick={() => {
                  setActiveCopyIndex(-1);
                  setActiveImage(null);
                }}
                className={cn(
                  "min-h-9 whitespace-nowrap rounded-xl px-2 py-2 text-[11px] font-bold uppercase tracking-wide transition-all sm:px-4 sm:text-xs",
                  activeCopyIndex === -1 ? "bg-[#2D3436] text-white" : "text-[#636E72] hover:bg-[#F7F7F5] hover:text-[#2D3436]"
                )}
              >
                Original
              </button>
              {[0, 1, 2].map((index) => {
                const copy = glaze.copies?.[index];
                return (
                <button
                  key={copy?.copyId || index}
                  type="button"
                  disabled={!copy}
                  onClick={() => {
                    setActiveCopyIndex(index);
                    setActiveImage(null);
                  }}
                  className={cn(
                    "min-h-9 whitespace-nowrap rounded-xl px-2 py-2 text-[11px] font-bold uppercase tracking-wide transition-all sm:px-4 sm:text-xs",
                    activeCopyIndex === index ? "bg-[#8a168a] text-white" : "text-[#636E72] hover:bg-[#F7F7F5] hover:text-[#2D3436]",
                    !copy && "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-[#636E72]"
                  )}
                >
                  Copia {index + 1}
                </button>
                );
              })}
            </div>
          )}
          {profile?.role === 'admin' && (
            <button 
              onClick={handleExportPDF}
              disabled={isExporting}
              className="flex min-h-10 items-center gap-2 rounded-xl border border-[#E4E4E2] px-4 py-2 text-sm font-medium text-[#636E72] hover:bg-white disabled:opacity-70"
              title="Exportar PDF"
            >
              {isExporting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Descargando...
                </>
              ) : (
                <>
                  <Download size={18} />
                  PDF
                </>
              )}
            </button>
          )}
          {profile?.role === 'admin' && (
            <button className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E4E2] text-[#636E72] hover:bg-white">
              <Printer size={18} />
            </button>
          )}
          <button className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E4E2] text-[#636E72] hover:bg-white">
            <Share2 size={18} />
          </button>
          <button onClick={() => onEdit(activeCopyIndex >= 0 ? activeCopyIndex : null)} className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-[#2D3436] px-6 py-2.5 text-sm font-medium text-white hover:bg-black sm:flex-none">
            <Edit2 size={18} />
            Editar Ficha
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[minmax(360px,580px)_1fr]">
        {/* Left Column: Photo */}
        <div className="space-y-6">
          <div className="w-full overflow-hidden rounded-[24px] bg-white shadow-sm sm:rounded-[32px]">
            <img 
              src={activeImage || visibleGlaze.mainImage || `https://picsum.photos/seed/${glaze.id}/800/600`} 
              className="w-full aspect-[4/3] object-cover transition-all duration-300 sm:aspect-[8/10]" 
              alt={visibleGlaze.name} 
              referrerPolicy="no-referrer"
            />
            {visibleImages.length > 1 && (
              <div className="flex gap-3 overflow-x-auto border-t border-[#F4F4F2] p-3 sm:p-4">
                {visibleImages.map((img, idx) => (
                  <button 
                    key={idx}
                    onClick={() => setActiveImage(img as string)}
                    className={cn(
                      "h-16 w-16 shrink-0 overflow-hidden rounded-xl border-2 transition-all",
                      (activeImage || visibleGlaze.mainImage) === img ? "border-[#2D3436] opacity-100" : "border-transparent opacity-60 hover:opacity-100"
                    )}
                  >
                    <img src={img as string} className="h-full w-full object-cover" alt="Thumbnail" referrerPolicy="no-referrer" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Name, Tech Data, Firing Details, Comments */}
        <div className="space-y-4 sm:space-y-6">
          <div className="rounded-[24px] bg-white p-5 shadow-sm sm:rounded-[32px] sm:p-8">
            <div className="flex flex-col-reverse items-start gap-3 sm:flex-row sm:justify-between">
              <div className="min-w-0">
                <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{visibleGlaze.name}</h1>
                <p className="mt-1 text-sm font-bold uppercase tracking-[0.2em] text-[#8a168a]">{visibleGlaze.code}</p>
              </div>
              <span className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-widest sm:px-4 sm:py-1.5 sm:text-xs ${
                visibleGlaze.status === 'published' ? 'bg-emerald-100 text-emerald-700' : 
                visibleGlaze.status === 'pending' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-700'
              }`}>
                {STATUS_LABELS[visibleGlaze.status]}
              </span>
            </div>

            <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 border-t-2 border-[#8a168a]/30 pt-6 md:grid-cols-4">
              <div className="space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Color</p>
                <p className="text-sm font-medium">{visibleGlaze.color}</p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Acabado</p>
                <p className="text-sm font-medium">{visibleGlaze.finish}</p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Textura</p>
                <p className="text-sm font-medium">{visibleGlaze.texture}</p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Uso</p>
                <p className="text-sm font-medium">
                  {visibleGlaze.usage && visibleGlaze.usage.length > 0 ? visibleGlaze.usage.join(', ') : 'No especificado'}
                </p>
              </div>
            </div>

            <div className="mt-7 border-t-2 border-[#8a168a]/30 pt-6 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-4">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <Thermometer size={12} className="text-[#8a168a]" />
                  <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Temperatura</p>
                </div>
                <p className="text-sm font-medium">{visibleGlaze.temperature || 'No especificada'}</p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <FlaskConical size={12} className="text-[#8a168a]" />
                  <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Atmósfera</p>
                </div>
                <p className="text-sm font-medium">{visibleGlaze.atmosphere || 'Oxidación'}</p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <Tag size={12} className="text-[#8a168a]" />
                  <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Pasta</p>
                </div>
                <p className="text-sm font-medium">{visibleGlaze.clayBody || 'Gres / Porcelana'}</p>
              </div>
            </div>

            <div className="mt-7 border-t-2 border-[#8a168a]/30 pt-6">
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-1">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <User size={12} className="text-[#8a168a]" />
                    <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Autor</p>
                  </div>
                  <p className="text-sm font-medium">{visibleGlaze.authorName}</p>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <Calendar size={12} className="text-[#8a168a]" />
                    <p className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Creado</p>
                  </div>
                  <p className="text-sm font-medium">
                    {toMillis(visibleGlaze.createdAt)
                      ? new Date(toMillis(visibleGlaze.createdAt) as number).toLocaleDateString()
                      : 'Reciente'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Comments Section (escritorio: junto a los datos; móvil: tras la fórmula) */}
          <div className="hidden lg:block">{commentsSection}</div>
        </div>
      </div>

      {/* Recipe & Observations - Side by Side */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Recipe Table */}
      <div className="rounded-[24px] bg-white p-5 shadow-sm sm:rounded-[32px] sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D5D0CC] pb-4 sm:pb-6">
          <h3 className="text-lg font-semibold tracking-tight">Fórmula Técnica</h3>
          <div className="flex gap-4 text-xs font-bold uppercase tracking-widest text-[#8a168a]">
            <span>Base: {Math.round((visibleGlaze.recipe.totalBase || 0) * 100) / 100}g</span>
          </div>
        </div>

        <div className="mt-6 space-y-8 sm:mt-8 sm:space-y-10">
          <div className="space-y-6">
            <h4 className="text-xs font-bold uppercase tracking-widest text-[#2D3436]">Composición Base</h4>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#D5D0CC] text-left text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">
                  <th className="pb-3">Material</th>
                  <th className="pb-3 text-right">Cantidad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D5D0CC]">
                {visibleGlaze.recipe.base.map((item, i) => (
                  <tr key={i}>
                    <td className="break-words py-3 pr-3 font-medium">{item.material}</td>
                    <td className="whitespace-nowrap py-3 text-right font-mono">{item.amount.toFixed(1)}</td>
                  </tr>
                ))}
                <tr className="bg-[#F7F7F5]/50">
                  <td className="py-3 font-bold">Total Base</td>
                  <td className="py-3 text-right font-bold font-mono">
                    {visibleGlaze.recipe.base.reduce((acc, i) => acc + i.amount, 0).toFixed(1)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="space-y-6">
            <h4 className="text-xs font-bold uppercase tracking-widest text-[#2D3436]">Adicionales</h4>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#D5D0CC] text-left text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">
                  <th className="pb-3">Material</th>
                  <th className="pb-3 text-right">Cantidad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D5D0CC]">
                {visibleGlaze.recipe.additional.map((item, i) => (
                  <tr key={i}>
                    <td className="break-words py-3 pr-3 font-medium">{item.material}</td>
                    <td className="whitespace-nowrap py-3 text-right font-mono">{item.amount.toFixed(1)}</td>
                  </tr>
                ))}
                {visibleGlaze.recipe.additional.length === 0 && (
                  <tr><td colSpan={2} className="py-4 text-center text-xs text-[#8a168a]">Sin adicionales</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Observations */}
      <div className="rounded-[24px] bg-white p-5 shadow-sm sm:rounded-[32px] sm:p-8">
        <h3 className="text-lg font-semibold tracking-tight">Observaciones de Laboratorio</h3>
        <div className="mt-6 text-sm leading-relaxed text-[#636E72] whitespace-pre-wrap">
          {visibleGlaze.observations || "Sin observaciones adicionales registradas."}
        </div>
      </div>
      </div>

      <div className="lg:hidden">{commentsSection}</div>

      {/* Extended Tech Modules */}
      <GlazeTechSections glaze={techGlaze} />
    </div>
  );
}

function ChevronRight({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>;
}
