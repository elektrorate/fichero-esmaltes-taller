import { useState, useEffect, useMemo } from 'react';
import { glazeRepo, activityRepo, toMillis, formatDate, RECALCULOS_COLLECTION, type ActivityEvent } from '../lib/glazesRepo';
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { Glaze, UserProfile } from '../types';
import { motion } from 'motion/react';
import { Database, Clock, CheckCircle, AlertCircle, ChevronRight } from 'lucide-react';
import { STATUS_LABELS } from '../constants';

interface DashboardProps {
  onNavigate: (view: string, id?: string) => void;
  profile: UserProfile | null;
}

export type { ActivityEvent };

const EDITION_LABELS: Record<ActivityEvent['type'], string> = {
  edit: 'Ficha modificada',
  recalc: 'Recalculada',
  publish: 'Publicada',
};

const getDateMs = toMillis;
const fmtShortDate = (value: unknown) => formatDate(value, 'Reciente');

type RecentItem = Glaze & { inRecalculoArea?: boolean };

export default function Dashboard({ onNavigate, profile }: DashboardProps) {
  const uid = profile?.uid ?? null;
  const [glazes, setGlazes] = useState<Glaze[]>([]);
  const [recalcItems, setRecalcItems] = useState<Glaze[]>([]);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);

  useEffect(() => glazeRepo.subscribeAll(
    (items) => setGlazes(items),
    error => console.error('Error cargando las fichas:', error),
  ), []);

  useEffect(() => activityRepo.subscribeRecent(
    15,
    (events) => setActivity(events as ActivityEvent[]),
    error => console.error('Error cargando historial de actividad:', error),
  ), []);

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      query(collection(db, `${RECALCULOS_COLLECTION}/${uid}/items`), orderBy('updatedAt', 'desc')),
      (snapshot) => setRecalcItems(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Glaze))),
      (error) => console.error('Error cargando área de recálculo en dashboard:', error),
    );
  }, [uid]);

  const stats = useMemo(() => ({
    total: glazes.length,
    pending: glazes.filter(g => g.status === 'pending').length,
    validated: glazes.filter(g => g.status === 'validated').length,
    lowInventory: glazes.filter(g => g.inventoryLevel !== undefined && g.inventoryLevel <= 25)
  }), [glazes]);

  const derivedRecent: RecentItem[] = useMemo(() => {
    const repos = glazes.map(g => ({ ...g } as RecentItem));
    const area = recalcItems.map(g => ({ ...g, inRecalculoArea: true } as RecentItem));
    return [...repos, ...area]
      .sort((a, b) => getDateMs(b.updatedAt || b.createdAt) - getDateMs(a.updatedAt || a.createdAt))
      .slice(0, 8);
  }, [glazes, recalcItems]);

  const cards = [
    { label: 'Total esmaltes', value: stats.total, icon: Database, view: 'repository' },
    { label: 'Pendientes', value: stats.pending, icon: AlertCircle, view: 'draft-tests' },
    { label: 'Formulados', value: stats.validated, icon: CheckCircle, view: 'formuladas' },
    { label: 'Inventario bajo', value: stats.lowInventory.length, icon: Clock, view: 'inventory-alerts', alert: stats.lowInventory.length > 0 },
  ];

  const badgeToneClass: Record<string, string> = {
    emerald: '#4DBD79',
    purple: '#EE3B2B',
    amber: '#DAB741',
    gray: '#A3A3A3',
  };

  const imageById = useMemo(
    () => new Map(glazes.filter(g => g.id && g.mainImage).map(g => [g.id as string, g.mainImage as string])),
    [glazes],
  );

  // Reparto real de acabados sobre el total de fichas (antes eran números
  // aleatorios que cambiaban en cada recarga).
  const finishDistribution = useMemo(() => {
    const counts = new Map<string, number>();
    glazes.forEach(g => {
      const finish = (g.finish || '').trim();
      if (finish) counts.set(finish, (counts.get(finish) || 0) + 1);
    });
    const total = glazes.length || 1;
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([label, count]) => ({ label, count, percent: Math.round((count / total) * 100) }));
  }, [glazes]);

  const historyRows = useMemo(() => {
    if (activity.length > 0) {
      // Historial real de actividad: cada guardado genera un evento con su marca de tiempo.
      return activity.slice(0, 10).map((ev) => ({
        key: `act-${ev.id}`,
        name: ev.name,
        subtitle: ev.code ? `#${ev.code}` : '',
        badge: {
          label: EDITION_LABELS[ev.type] || ev.type,
          tone: ev.type === 'publish' ? 'emerald' : ev.type === 'recalc' ? 'purple' : ev.type === 'edit' ? 'gray' : 'gray',
        },
        date: fmtShortDate(ev.at),
        image: (ev.glazeId && imageById.get(ev.glazeId)) || '',
        onOpen: () => {
          if (ev.glazeId) onNavigate('detail', ev.glazeId);
        },
      }));
    }
    // Respaldo: derivado del campo updatedAt de repositorio y área de recálculo.
    return derivedRecent.map((g) => ({
      key: `derived-${g.id}`,
      name: g.name,
      subtitle: `${g.code || ''}${g.color ? ' • ' + g.color : ''}`,
      badge: g.inRecalculoArea
        ? { label: 'En recálculo', tone: 'purple' }
        : {
            label: STATUS_LABELS[g.status] ?? g.status,
            tone: g.status === 'published' ? 'emerald' : g.status === 'pending' ? 'amber' : 'gray',
          },
      date: fmtShortDate(g.updatedAt || g.createdAt),
      image: g.mainImage || '',
      onOpen: () => (g.inRecalculoArea ? onNavigate('recalculo') : g.id ? onNavigate('detail', g.id) : undefined),
    }));
  }, [activity, derivedRecent, onNavigate]);

  return (
    <div className="space-y-4 lg:space-y-6">
      {stats.lowInventory.length > 0 && (
        <motion.button
          type="button"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          onClick={() => onNavigate('inventory-alerts')}
          className="flex w-full items-center gap-3 rounded-2xl bg-[#FCE6E4] p-4 text-left transition-colors hover:bg-[#F9DAD6]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FDFDFD] text-[#EE3B2B]">
            <AlertCircle size={20} strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-[#C5221A]">Inventario crítico</span>
            <span className="mt-0.5 block text-[13px] leading-[18px] text-[#8E1D16]">
              {stats.lowInventory.length} {stats.lowInventory.length === 1 ? 'esmalte está' : 'esmaltes están'} al 25 % o menos.
            </span>
          </span>
          <span className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-[#FDFDFD] px-3 text-[13px] font-semibold text-[#C5221A]">
            Revisar <ChevronRight size={15} strokeWidth={2} />
          </span>
        </motion.button>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {cards.map((card, i) => (
          <motion.button
            type="button"
            key={card.label}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            onClick={() => onNavigate(card.view)}
            className="flex min-h-[104px] flex-col justify-between rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 text-left shadow-[0_4px_12px_rgba(0,0,0,0.035)] transition-colors hover:bg-[#FAFAFA] lg:p-5"
          >
            <span className="flex w-full items-start justify-between gap-2">
              <span className="text-[13px] leading-[18px] text-[#6B6B6B]">{card.label}</span>
              <card.icon size={18} strokeWidth={1.7} className={card.alert ? 'text-[#EE3B2B]' : 'text-[#A3A3A3]'} />
            </span>
            <span className={`mt-3 text-[28px] font-bold leading-[34px] tracking-[-0.6px] tabular-nums ${card.alert ? 'text-[#C5221A]' : ''}`}>{card.value}</span>
          </motion.button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-6">
        <section className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:col-span-2 lg:p-6">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="text-base font-bold tracking-[-0.15px]">Últimas fichas modificadas</h2>
            <button type="button" onClick={() => onNavigate('repository')} className="-mr-2 flex h-9 items-center gap-1 rounded-full px-3 text-[13px] text-[#6B6B6B] hover:bg-[#F2F2F2]">
              Ver todo <ChevronRight size={15} />
            </button>
          </div>
          {historyRows.length > 0 ? (
            <ul className="divide-y divide-[#EFEFEF]">
              {historyRows.map((row) => (
                <li key={row.key}>
                  <button
                    type="button"
                    onClick={() => row.onOpen?.()}
                    className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-3 text-left transition-colors hover:bg-[#F5F5F5]"
                  >
                    {row.image ? (
                      <img src={row.image} className="h-12 w-12 shrink-0 rounded-xl bg-[#EFE6D8] object-cover" alt="" loading="lazy" />
                    ) : (
                      <span className="h-12 w-12 shrink-0 rounded-xl bg-[#EFE6D8]" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm font-semibold leading-5">{row.name}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-xs leading-4 text-[#737373]">
                        <i className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: badgeToneClass[row.badge.tone] }} />
                        <span className="truncate">{row.badge.label}{row.subtitle ? ` · ${row.subtitle.replace(/^#/, '')}` : ''}</span>
                      </span>
                    </span>
                    <span className="shrink-0 self-start pt-0.5 text-[11px] leading-4 text-[#737373] tabular-nums">{row.date}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-10 text-center text-sm text-[#6B6B6B]">No hay actividad registrada aún.</p>
          )}
        </section>

        <section className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6">
          <h2 className="text-base font-bold tracking-[-0.15px]">Acabados</h2>
          <div className="mt-4 space-y-4">
            {finishDistribution.length === 0 && <p className="text-sm text-[#6B6B6B]">Aún no hay fichas con acabado.</p>}
            {finishDistribution.map(({ label, count, percent }) => (
              <div key={label} className="space-y-1.5">
                <div className="flex justify-between text-[13px]">
                  <span>{label}</span>
                  <span className="text-[#737373] tabular-nums" title={`${count} fichas`}>{percent} %</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#F2F2F2]">
                  <div className="h-full rounded-full bg-[#1A1A1A]" style={{ width: `${percent}%` }} />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
