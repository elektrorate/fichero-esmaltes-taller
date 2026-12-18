import { useState, useEffect, useMemo } from 'react';
import { glazeRepo, activityRepo, toMillis, formatDate, RECALCULOS_COLLECTION, type ActivityEvent } from '../lib/glazesRepo';
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { Glaze, UserProfile } from '../types';
import { motion } from 'motion/react';
import { Database, Clock, CheckCircle, AlertCircle, TrendingUp } from 'lucide-react';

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
    { label: 'Total Esmaltes', value: stats.total, icon: Database, color: 'text-blue-500', bg: 'bg-blue-50' },
    { label: 'Pendientes', value: stats.pending, icon: AlertCircle, color: 'text-amber-500', bg: 'bg-amber-50' },
    { label: 'Formulados', value: stats.validated, icon: CheckCircle, color: 'text-emerald-500', bg: 'bg-emerald-50' },
    { label: 'Inventario bajo', value: stats.lowInventory.length, icon: Clock, color: 'text-purple-500', bg: 'bg-purple-50' },
  ];

  const badgeToneClass: Record<string, string> = {
    emerald: 'bg-emerald-100 text-emerald-700',
    purple: 'bg-[#FBF7FA] text-[#8a168a]',
    amber: 'bg-amber-100 text-amber-700',
    gray: 'bg-gray-100 text-gray-700',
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
            label: g.status,
            tone: g.status === 'published' ? 'emerald' : g.status === 'pending' ? 'amber' : 'gray',
          },
      date: fmtShortDate(g.updatedAt || g.createdAt),
      image: g.mainImage || '',
      onOpen: () => (g.inRecalculoArea ? onNavigate('recalculo') : g.id ? onNavigate('detail', g.id) : undefined),
    }));
  }, [activity, derivedRecent, onNavigate]);

  return (
    <div className="space-y-4 sm:space-y-8">
      {stats.lowInventory.length > 0 && (
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-[24px] bg-red-50 border border-red-100 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm"
        >
          <div className="flex items-start md:items-center gap-4">
            <div className="rounded-full bg-red-100 p-3 text-red-600 shrink-0">
              <AlertCircle size={24} />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-red-900 tracking-tight">Alerta de Inventario Crítico</h3>
              <p className="text-sm text-red-700 mt-1">
                Existen {stats.lowInventory.length} {stats.lowInventory.length === 1 ? 'materia prima' : 'materias primas'} con existencias al 25% o menos. Requieren reabastecimiento pronto.
              </p>
            </div>
          </div>
          <button 
            onClick={() => onNavigate('inventory-alerts')}
            className="shrink-0 rounded-xl bg-red-600 px-6 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-red-700 transition"
          >
            Revisar Inventario
          </button>
        </motion.div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-4">
        {cards.map((card, i) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.1 }}
            className="rounded-[24px] bg-white p-4 shadow-sm sm:p-6"
          >
            <div className="flex items-center justify-between">
              <div className={card.bg + " rounded-xl p-2.5"}>
                <card.icon className={card.color} size={20} />
              </div>
            </div>
            <div className="mt-4">
              <p className="text-xs font-medium text-[#636E72] sm:text-sm">{card.label}</p>
              <h4 className="mt-1 text-2xl font-semibold tracking-tight">{card.value}</h4>
            </div>
          </motion.div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:gap-8 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-6">
          <div className="rounded-[24px] bg-white p-5 shadow-sm sm:p-8">
            <h3 className="text-lg font-semibold tracking-tight">Últimas Fichas Modificadas</h3>
            <div className="mt-6 space-y-4">
              {historyRows.length > 0 ? historyRows.map((row) => (
                <div 
                  key={row.key} 
                  onClick={() => row.onOpen?.()}
                  className="group -mx-2 flex cursor-pointer items-center gap-3 rounded-2xl p-2 transition-all hover:bg-[#F7F7F5] sm:mx-0 sm:gap-4 sm:p-3"
                >
                  {row.image ? (
                    <img
                      src={row.image}
                      className="h-12 w-12 shrink-0 rounded-xl object-cover sm:h-14 sm:w-14"
                      alt={row.name}
                      loading="lazy"
                    />
                  ) : (
                    <div className="h-12 w-12 shrink-0 rounded-xl bg-[#F4F4F2] sm:h-14 sm:w-14" aria-hidden="true" />
                  )}
                  <div className="flex-1 min-w-0">
                    <h5 className="text-sm font-semibold leading-snug line-clamp-2 sm:truncate">{row.name}</h5>
                    <p className="text-xs text-[#636E72] truncate">{row.subtitle}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className={`inline-block max-w-[7.5rem] truncate rounded-full px-2 py-1 align-middle text-[9px] font-bold uppercase tracking-wider sm:max-w-none sm:px-2.5 sm:text-[10px] ${badgeToneClass[row.badge.tone]}`}>
                      {row.badge.label}
                    </span>
                    <p className="mt-1 text-[10px] text-[#B2BEC3]">{row.date}</p>
                  </div>
                </div>
              )) : (
                <p className="text-center text-sm text-[#636E72] py-10">No hay actividad registrada aún.</p>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="rounded-[24px] bg-white p-5 shadow-sm sm:p-8">
            <h3 className="text-lg font-semibold tracking-tight">Distribución</h3>
            <div className="mt-6 space-y-4">
              {finishDistribution.length === 0 && (
                <p className="text-sm text-[#636E72]">Aún no hay fichas con acabado.</p>
              )}
              {finishDistribution.map(({ label, count, percent }) => (
                <div key={label} className="space-y-2">
                  <div className="flex justify-between text-xs font-medium">
                    <span>{label}</span>
                    <span title={`${count} fichas`}>{percent}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#F4F4F2]">
                    <div className="h-full rounded-full bg-[#2D3436]" style={{ width: `${percent}%` }}></div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
