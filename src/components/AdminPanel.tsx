import { useState, useEffect } from 'react';
import { db, auth } from '../lib/firebase';
import { collection, onSnapshot, updateDoc, doc, query, orderBy, setDoc, serverTimestamp, deleteDoc } from 'firebase/firestore';
import { glazeRepo, toRepoError } from '../lib/glazesRepo';
import { UserProfile, UserRole, Glaze } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { Mail, ShieldCheck, UserPlus, X, Loader2, Check, Database, Trash2, ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';

export default function AdminPanel() {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [invites, setInvites] = useState<{ email: string, role: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [newUser, setNewUser] = useState({ email: '', displayName: '', role: 'collaborator' as UserRole });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [userToDelete, setUserToDelete] = useState<UserProfile | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const onError = (context: string) => (error: Error) => {
      console.error(`Error cargando ${context}:`, error);
      setLoadError(error.message);
      setLoading(false);
    };

    const unsubscribeUsers = onSnapshot(
      query(collection(db, 'users'), orderBy('createdAt', 'desc')),
      snapshot => setUsers(snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile))),
      onError('usuarios'),
    );

    const unsubscribeInvites = onSnapshot(
      query(collection(db, 'invites'), orderBy('createdAt', 'desc')),
      snapshot => {
        setInvites(snapshot.docs.map(doc => ({ email: doc.id, ...doc.data() } as { email: string; role: string })));
        setLoading(false);
      },
      onError('invitaciones'),
    );

    return () => {
      unsubscribeUsers();
      unsubscribeInvites();
    };
  }, []);

  const handleRoleChange = async (uid: string, newRole: UserRole) => {
    try {
      await updateDoc(doc(db, 'users', uid), { role: newRole });
    } catch (error) {
      setMessage({ type: 'error', text: toRepoError(error, 'users').message });
    }
  };

  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

  const handleDeleteUser = async () => {
    if (!userToDelete) return;

    if (auth.currentUser?.uid === userToDelete.uid) {
      setMessage({ type: 'error', text: 'No puedes eliminar tu propio usuario desde este panel.' });
      setUserToDelete(null);
      return;
    }

    setIsSubmitting(true);
    setMessage(null);

    try {
      await deleteDoc(doc(db, 'users', userToDelete.uid));
      setMessage({ type: 'success', text: `Usuario ${userToDelete.displayName} eliminado del panel.` });
      setUserToDelete(null);
    } catch (error) {
      console.error(error);
      setMessage({ type: 'error', text: 'No se pudo eliminar el usuario.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setMessage(null);
    try {
      const email = newUser.email.toLowerCase().trim();
      const existingUser = users.find(u => u.email.toLowerCase() === email);
      
      if (existingUser) {
        await handleRoleChange(existingUser.uid, newUser.role);
        setMessage({ type: 'success', text: `Rol de ${existingUser.displayName} actualizado a ${newUser.role}.` });
        setTimeout(() => setIsAddModalOpen(false), 2000);
      } else {
        // Pre-authorize the email
        await setDoc(doc(db, 'invites', email), {
          email,
          role: newUser.role,
          createdAt: serverTimestamp()
        });
        setMessage({ type: 'success', text: `Email ${email} pre-autorizado como ${newUser.role}.` });
        setTimeout(() => setIsAddModalOpen(false), 2000);
      }
    } catch (error) {
      console.error(error);
      setMessage({ type: 'error', text: 'Error al procesar la solicitud.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const seedExamples = async () => {
    setIsSubmitting(true);
    setMessage({ type: 'success', text: 'Generando recetas de ejemplo...' });
    try {
      const examples: Partial<Glaze>[] = [
        {
          name: 'Azul Cobalto Profundo',
          code: 'A-BR-FS-001',
          mainImage: 'https://picsum.photos/seed/cobalt-glaze/800/600',
          finish: 'Brillante',
          color: 'Azul',
          texture: 'Liso',
          usage: ['Apto para vajilla / food safe'],
          chemicalFamily: 'Feldespático',
          observations: 'Esmalte muy estable a 1240ºC. Ideal para piezas de uso diario.',
          status: 'published',
          recipe: {
            base: [
              { material: 'Feldespato Potásico', amount: 40 },
              { material: 'Cuarzo', amount: 30 },
              { material: 'Caolín', amount: 20 },
              { material: 'Carbonato de Calcio', amount: 10 }
            ],
            additional: [
              { material: 'Óxido de Cobalto', amount: 1.5 },
              { material: 'Bentonita', amount: 2 }
            ],
            totalBase: 100
          }
        },
        {
          name: 'Blanco Hueso Mate',
          code: 'B-MT-DC-002',
          mainImage: 'https://picsum.photos/seed/white-matte/800/600',
          finish: 'Mate',
          color: 'Blanco',
          texture: 'Sedoso',
          usage: ['Decorativo'],
          chemicalFamily: 'Magnesio',
          observations: 'Textura sedosa al tacto. No apto para ácidos fuertes.',
          status: 'published',
          recipe: {
            base: [
              { material: 'Nefelina Sienita', amount: 50 },
              { material: 'Talco', amount: 20 },
              { material: 'Caolín', amount: 15 },
              { material: 'Sílice', amount: 15 }
            ],
            additional: [
              { material: 'Óxido de Zinc', amount: 5 },
              { material: 'Dióxido de Titanio', amount: 3 }
            ],
            totalBase: 100
          }
        },
        {
          name: 'Verde Celadón Suave',
          code: 'V-ST-FS-003',
          mainImage: 'https://picsum.photos/seed/celadon/800/600',
          finish: 'Satinado',
          color: 'Verde',
          texture: 'Liso',
          usage: ['Apto para vajilla / food safe'],
          chemicalFamily: 'Cenizas',
          observations: 'Clásico celadón de reducción. En oxidación da un tono verde agua muy suave.',
          status: 'published',
          recipe: {
            base: [
              { material: 'Ceniza de Madera', amount: 40 },
              { material: 'Feldespato Sódico', amount: 30 },
              { material: 'Arcilla de Bola', amount: 30 }
            ],
            additional: [
              { material: 'Óxido de Hierro Rojo', amount: 0.8 }
            ],
            totalBase: 100
          }
        },
        {
          name: 'Rojo Sangre de Buey',
          code: 'R-OP-DC-004',
          mainImage: 'https://picsum.photos/seed/oxblood/800/600',
          finish: 'Opaco',
          color: 'Rojo',
          texture: 'Liso',
          usage: ['Decorativo'],
          chemicalFamily: 'Borosilicato',
          observations: 'Requiere curva de enfriamiento lenta para desarrollar el color rojo profundo.',
          status: 'published',
          recipe: {
            base: [
              { material: 'Frita de Boro', amount: 60 },
              { material: 'Cuarzo', amount: 20 },
              { material: 'Caolín', amount: 20 }
            ],
            additional: [
              { material: 'Óxido de Cobre', amount: 2 },
              { material: 'Carbonato de Bario', amount: 3 }
            ],
            totalBase: 100
          }
        },
        {
          name: 'Miel de Abeja Cristalino',
          code: 'Y-CR-FS-005',
          mainImage: 'https://picsum.photos/seed/honey-glaze/800/600',
          finish: 'Cristalino',
          color: 'Amarillo',
          texture: 'Liso',
          usage: ['Apto para vajilla / food safe'],
          chemicalFamily: 'Zinc',
          observations: 'Esmalte muy fluido. Usar platos de goteo.',
          status: 'published',
          recipe: {
            base: [
              { material: 'Frita Plúmbica', amount: 70 },
              { material: 'Sílice', amount: 20 },
              { material: 'Caolín', amount: 10 }
            ],
            additional: [
              { material: 'Óxido de Hierro Amarillo', amount: 4 },
              { material: 'Óxido de Zinc', amount: 2 }
            ],
            totalBase: 100
          }
        },
        {
          name: 'Cristalino Base Transparente',
          code: 'TR-BR-FS-006',
          mainImage: 'https://picsum.photos/seed/clear-glaze/800/600',
          finish: 'Brillante',
          color: 'Transparente',
          texture: 'Liso',
          usage: ['Apto para vajilla / food safe'],
          chemicalFamily: 'Borosilicato',
          observations: 'Base transparente universal para alta temperatura (Cono 6).',
          status: 'published',
          recipe: {
            base: [
              { material: 'Wollastonita', amount: 20 },
              { material: 'Frita Ferro 3134', amount: 20 },
              { material: 'Caolín EPK', amount: 20 },
              { material: 'Sílice 325', amount: 30 },
              { material: 'Gerstley Borate', amount: 10 }
            ],
            additional: [],
            totalBase: 100
          }
        }
      ];

      for (const example of examples) {
        await glazeRepo.create(example);
      }
      setMessage({ type: 'success', text: '6 Recetas de ejemplo creadas con éxito.' });
    } catch (error) {
      console.error(error);
      setMessage({ type: 'error', text: toRepoError(error, 'glazes').message });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) return <div className="py-20 text-center text-[#6B6B6B]">Cargando gestión de usuarios...</div>;
  if (loadError) return <div role="alert" className="rounded-2xl bg-[#FCE6E4] p-5 text-sm text-[#C5221A]">No se pudo cargar el panel: {loadError}</div>;

  const ROLE_NAMES: Record<string, string> = { admin: 'Administrador', editor: 'Editor técnico', reviewer: 'Revisor', collaborator: 'Colaborador' };

  return (
    <div className="space-y-6">
      {message && !isAddModalOpen && (
        <div role="status" className={cn('rounded-xl p-4 text-sm', message.type === 'success' ? 'bg-[#E3F4EA] text-[#246B46]' : 'bg-[#FCE6E4] text-[#C5221A]')}>
          {message.text}
        </div>
      )}

      <section className="space-y-3" aria-labelledby="users-title">
        <div className="flex items-center justify-between gap-3 px-1 lg:px-0">
          <h2 id="users-title" className="flex items-center gap-2 text-base font-bold tracking-[-0.15px]">
            <ShieldCheck size={19} strokeWidth={1.7} className="text-[#EE3B2B]" /> Usuarios
            <span className="text-sm font-normal text-[#737373] tabular-nums">{users.length}</span>
          </h2>
          <button
            onClick={() => setIsAddModalOpen(true)}
            className="flex h-11 items-center justify-center gap-2 rounded-full bg-[#1A1A1A] px-4 text-[13px] font-semibold text-white hover:bg-black"
          >
            <UserPlus size={17} strokeWidth={1.8} className="shrink-0" />
            Invitar
          </button>
        </div>

        <ul className="divide-y divide-[#EFEFEF] overflow-hidden rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] shadow-[0_4px_12px_rgba(0,0,0,0.035)]">
          {users.map((user) => {
            const isSelf = auth.currentUser?.uid === user.uid;
            return (
              <li key={user.uid} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:gap-4">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {user.photoURL ? (
                    <img src={user.photoURL} className="h-10 w-10 shrink-0 rounded-full object-cover" alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EFE6D8] text-sm">{(user.displayName || user.email || '?').charAt(0).toUpperCase()}</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{user.displayName}{isSelf && <span className="ml-1.5 font-normal text-[#737373]">(tú)</span>}</p>
                    <p className="truncate text-xs text-[#737373]">{user.email}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 md:w-72">
                  <label className="relative min-w-0 flex-1">
                    <span className="sr-only">Rol de {user.displayName}</span>
                    <select
                      value={user.role}
                      onChange={(e) => handleRoleChange(user.uid, e.target.value as UserRole)}
                      className="h-11 w-full appearance-none rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] pl-3 pr-8 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-[#1A1A1A] disabled:text-[#1A1A1A]"
                    >
                      <option value="collaborator">Colaborador</option>
                      <option value="editor">Editor técnico</option>
                      <option value="reviewer">Revisor</option>
                      <option value="admin">Administrador</option>
                    </select>
                    <ChevronDown size={15} strokeWidth={1.7} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#737373]" />
                  </label>
                  <button
                    type="button"
                    onClick={() => setUserToDelete(user)}
                    disabled={isSelf}
                    aria-label={`Eliminar a ${user.displayName}`}
                    title={isSelf ? 'No puedes eliminar tu propio usuario' : 'Eliminar usuario'}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#C5221A] transition-colors hover:bg-[#FCE6E4] disabled:invisible"
                  >
                    <Trash2 size={17} strokeWidth={1.7} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {invites.length > 0 && (
        <section className="space-y-3" aria-labelledby="invites-title">
          <h2 id="invites-title" className="flex items-center gap-2 px-1 text-base font-bold tracking-[-0.15px] lg:px-0">
            <Mail size={19} strokeWidth={1.7} className="text-[#EE3B2B]" /> Invitaciones pendientes
            <span className="text-sm font-normal text-[#737373] tabular-nums">{invites.length}</span>
          </h2>
          <ul className="divide-y divide-[#EFEFEF] overflow-hidden rounded-2xl border border-dashed border-[#DADADA] bg-[#FDFDFD]">
            {invites.map((invite) => (
              <li key={invite.email} className="flex items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{invite.email}</p>
                  <p className="mt-0.5 text-xs text-[#737373]">{ROLE_NAMES[invite.role] ?? invite.role} · esperando primer ingreso</p>
                </div>
                <a
                  href={`mailto:${invite.email}?subject=Acceso a Esmaltes Rosier&body=Hola!%0A%0ASe te ha dado acceso al repositorio de esmaltes del taller.%0A%0A1. Ingresa a la página web.%0A2. Inicia sesión seleccionando tu cuenta de Google (${invite.email}).%0A3. ¡Listo! El sistema reconocerá tu permiso automáticamente.%0A%0ASaludos!`}
                  className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-[#E6E6E6] px-3.5 text-[13px] font-medium hover:bg-[#F2F2F2]"
                  title="Avisar por email"
                >
                  <Mail size={15} strokeWidth={1.7} />
                  Avisar
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Add User Modal */}
      <AnimatePresence>
        {isAddModalOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/25 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center sm:p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-[#FDFDFD] p-6 shadow-xl sm:p-8"
            >
              <div className="flex items-center justify-between mb-6">
                <h4 className="text-xl font-bold tracking-[-0.3px]">Invitar a alguien</h4>
                <button onClick={() => setIsAddModalOpen(false)} aria-label="Cerrar" className="-mr-2 flex h-10 w-10 items-center justify-center text-[#A3A3A3] hover:text-[#1A1A1A]">
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleAddUser} className="space-y-6">
                {message && (
                  <div className={cn(
                    "rounded-xl p-4 text-xs font-medium text-center",
                    message.type === 'success' ? "bg-[#E3F4EA] text-[#246B46]" : "bg-[#FCE6E4] text-[#C5221A]"
                  )}>
                    {message.text}
                  </div>
                )}
                <div className="space-y-2">
                  <label className="text-[13px] font-semibold">Email de Google</label>
                  <input 
                    required
                    type="email"
                    value={newUser.email}
                    onChange={e => setNewUser({ ...newUser, email: e.target.value })}
                    className="h-12 w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                    placeholder="ejemplo@correo.com"
                  />
                  <p className="text-xs text-[#6B6B6B]">Si el usuario no ha ingresado nunca, se le asignará este rol al entrar.</p>
                </div>

                <div className="space-y-2">
                  <label className="text-[13px] font-semibold">Rol</label>
                  <select 
                    value={newUser.role}
                    onChange={e => setNewUser({ ...newUser, role: e.target.value as UserRole })}
                    className="h-12 w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                  >
                    <option value="collaborator">Colaborador</option>
                    <option value="editor">Editor Técnico</option>
                    <option value="reviewer">Revisor</option>
                    <option value="admin">Administrador</option>
                  </select>
                </div>

                <button 
                  type="submit"
                  disabled={isSubmitting}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#1A1A1A] text-sm font-semibold text-white hover:bg-black disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check size={18} />}
                  Guardar invitación
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {userToDelete && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/25 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center sm:p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-[#FDFDFD] p-6 shadow-xl sm:p-8"
            >
              <div className="mb-6 flex items-center justify-between">
                <h4 className="text-xl font-bold tracking-[-0.3px]">Eliminar usuario</h4>
                <button onClick={() => setUserToDelete(null)} aria-label="Cerrar" className="-mr-2 flex h-10 w-10 items-center justify-center text-[#A3A3A3] hover:text-[#1A1A1A]">
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                <p className="text-sm text-[#6B6B6B]">
                  Vas a eliminar del panel a <strong className="text-[#1A1A1A]">{userToDelete.displayName}</strong>.
                </p>
                <p className="text-xs text-[#A3A3A3]">
                  Esto borra su documento en <code>users</code>, pero no elimina su cuenta de autenticación de Google/Firebase.
                </p>
              </div>

              <div className="mt-8 flex gap-3">
                <button
                  type="button"
                  onClick={() => setUserToDelete(null)}
                  className="h-12 flex-1 rounded-full border border-[#E6E6E6] px-4 text-sm font-medium hover:bg-[#F5F5F5]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleDeleteUser}
                  disabled={isSubmitting}
                  className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[#C5221A] px-4 text-sm font-semibold text-white hover:bg-[#A81B13] disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 size={16} />}
                  Eliminar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 lg:p-5">
          <h3 className="text-sm font-bold">Roles y permisos</h3>
          <dl className="mt-3 space-y-2.5 text-[13px] leading-[18px] text-[#6B6B6B]">
            <div><dt className="inline font-semibold text-[#1A1A1A]">Administrador: </dt><dd className="inline">control total del sistema y usuarios.</dd></div>
            <div><dt className="inline font-semibold text-[#1A1A1A]">Editor técnico: </dt><dd className="inline">crea y edita cualquier ficha.</dd></div>
            <div><dt className="inline font-semibold text-[#1A1A1A]">Revisor: </dt><dd className="inline">valida fichas y añade comentarios técnicos.</dd></div>
            <div><dt className="inline font-semibold text-[#1A1A1A]">Colaborador: </dt><dd className="inline">crea fichas propias y edita sus borradores.</dd></div>
          </dl>
        </div>
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 lg:p-5">
          <div>
            <h3 className="text-sm font-bold">Seguridad del taller</h3>
            <p className="mt-3 text-[13px] leading-[18px] text-[#6B6B6B]">
              Los cambios de rol son instantáneos. Confirma la identidad de cada persona antes de darle permisos de edición.
            </p>
          </div>
          <button
            onClick={seedExamples}
            disabled={isSubmitting}
            className="flex h-10 items-center justify-center gap-2 self-start rounded-full border border-[#E6E6E6] px-4 text-[13px] text-[#6B6B6B] hover:bg-[#F2F2F2] disabled:opacity-50"
          >
            <Database size={15} strokeWidth={1.7} />
            Cargar recetas de ejemplo
          </button>
        </div>
      </section>
    </div>
  );
}
