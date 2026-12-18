import { useState, useEffect, lazy, Suspense } from 'react';
import { auth, db, googleProvider } from './lib/firebase';
import { onAuthStateChanged, signInWithPopup, signOut, User as FirebaseUser } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp, deleteDoc } from 'firebase/firestore';
import { UserProfile, UserRole } from './types';
import { motion, AnimatePresence } from 'motion/react';
import { LayoutDashboard, Database, PlusCircle, Plus, Users, Settings, LogOut, FileClock, Flame, Layers, Menu, X, Loader2 } from 'lucide-react';
import { Wordmark, PageHeader, Initial } from './components/ui';
import { cn } from './lib/utils';

// Components
import Dashboard from './components/Dashboard';
import GlazeList, { type GlazeListFilters } from './components/GlazeList';
import { firingCurveGuard } from './firingCurve/guard';

// Vistas pesadas cargadas bajo demanda: el formulario (con la librería de
// Excel), el detalle (con la generación de PDF), la curva de cocción y los
// paneles de administración no se descargan hasta que se abren.
const GlazeForm = lazy(() => import('./components/GlazeForm'));
const GlazeDetail = lazy(() => import('./components/GlazeDetail'));
const AdminPanel = lazy(() => import('./components/AdminPanel'));
const SettingsPanel = lazy(() => import('./components/SettingsPanel'));
const FiringCurveView = lazy(() => import('./components/FiringCurveView'));

export type GlazeFilters = GlazeListFilters;


const ROLE_LABELS: Record<string, string> = { admin: 'Administrador', editor: 'Editor técnico', collaborator: 'Colaborador', reviewer: 'Revisor' };

type View = 'dashboard' | 'repository' | 'draft-tests' | 'formuladas' | 'create' | 'detail' | 'admin' | 'settings' | 'inventory-alerts' | 'firing-curve';

const VIEW_HASH: Record<string, View> = {
  dashboard: 'dashboard',
  repository: 'repository',
  'draft-tests': 'draft-tests',
  create: 'create',
  detail: 'detail',
  admin: 'admin',
  settings: 'settings',
  'inventory-alerts': 'inventory-alerts',
  'firing-curve': 'firing-curve',
  formuladas: 'formuladas',
};

function viewFromHash(hash: string): View | null {
  const key = hash.replace(/^#\/?/, '').trim();
  if (!key) return null;
  return VIEW_HASH[key] ?? null;
}

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  // La vista inicial sale del enlace (#/repository...). Leerla aquí y no en un
  // efecto evita que el modo estricto de React la pise con 'dashboard'.
  const [currentView, setCurrentView] = useState<View>(() => {
    const fromHash = viewFromHash(window.location.hash);
    return fromHash && fromHash !== 'detail' ? fromHash : 'dashboard';
  });
  const [selectedGlazeId, setSelectedGlazeId] = useState<string | null>(null);
  const [selectedCopyIndex, setSelectedCopyIndex] = useState<number | null>(null);
  // Se incrementa al pedir una ficha nueva para remontar GlazeForm. Sin esto la
  // vista "create" → "create" reutiliza la instancia y el id de la ficha creada
  // anteriormente, que el siguiente guardado sobrescribiría.
  const [createNonce, setCreateNonce] = useState(0);
  const [isDesktop, setIsDesktop] = useState(() => window.innerWidth >= 1024);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [showFilters, setShowFilters] = useState(() => window.innerWidth >= 1024);
  
  const [searchQuery, setSearchQuery] = useState('');

  const [loginError, setLoginError] = useState<string | null>(null);

  useEffect(() => {
    window.history.replaceState(null, '', `#/${currentView}`);
  }, [currentView]);

  useEffect(() => {
    const onHashChange = () => {
      const target = viewFromHash(window.location.hash);
      if (target === null || target === 'detail') return;
      if (currentView === 'firing-curve' && target !== 'firing-curve' && !firingCurveGuard.check()) {
        window.location.hash = `#/${currentView}`;
        return;
      }
      setCurrentView(target);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [currentView]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setLoading(true);
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          const userDoc = await getDoc(doc(db, 'users', firebaseUser.uid));
          const email = firebaseUser.email?.toLowerCase();
          // El rol de administrador semilla lo concede `firestore.rules`, no el
          // cliente: aquí solo se solicita y se muestra lo que el servidor ya
          // aceptó, de modo que un usuario no pueda auto-asignarse admin.
          const isAdminEmail = email === 'erick@kgbycia.com';

          if (userDoc.exists()) {
            setProfile(userDoc.data() as UserProfile);
          } else {
            // Solo entra quien tiene invitación (o el administrador semilla).
            // `firestore.rules` lo exige también: esto solo evita un error
            // genérico y explica qué pasa.
            let role: UserRole | null = isAdminEmail ? 'admin' : null;
            if (email && !isAdminEmail) {
              const inviteDoc = await getDoc(doc(db, 'invites', email));
              if (inviteDoc.exists()) {
                role = inviteDoc.data().role as UserRole;
              }
            }

            if (!role) {
              setLoginError(`La cuenta ${firebaseUser.email ?? ''} no tiene acceso a este repositorio. Pide a un administrador que te invite.`);
              await signOut(auth);
              setLoading(false);
              return;
            }

            // Create default profile
            const newProfile: UserProfile = {
              uid: firebaseUser.uid,
              email: firebaseUser.email || '',
              displayName: firebaseUser.displayName || 'Usuario',
              photoURL: firebaseUser.photoURL || '',
              role,
              createdAt: null,
            };
            // `serverTimestamp()` se aplica solo en la escritura: es un centinela
            // de FieldValue, no un valor de Timestamp.
            await setDoc(doc(db, 'users', firebaseUser.uid), {
              ...newProfile,
              createdAt: serverTimestamp(),
            });
            setProfile(newProfile);

            // Clean up invite if it existed
            if (email) {
              try {
                await deleteDoc(doc(db, 'invites', email));
              } catch (e) {
                console.error('Error deleting invite:', e);
              }
            }
          }
          setLoginError(null);
        } catch (error) {
          console.error('Error fetching profile:', error);
          setLoginError('Error al cargar el perfil. Por favor, intenta de nuevo.');
        }
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const handleViewportChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) {
        setIsSidebarOpen(true);
      }
    };

    setIsDesktop(mediaQuery.matches);
    mediaQuery.addEventListener('change', handleViewportChange);
    return () => mediaQuery.removeEventListener('change', handleViewportChange);
  }, []);

  const handleLogin = async () => {
    setLoginError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      console.error('Login error:', error);
      if (error.code === 'auth/unauthorized-domain') {
        setLoginError('Este dominio no está autorizado en Firebase Authentication. Añade este dominio en Firebase Console > Authentication > Settings > Authorized domains.');
      } else if (error.code === 'auth/operation-not-allowed') {
        setLoginError('El acceso con Google no está habilitado en Firebase Authentication para este proyecto.');
      } else if (error.code === 'auth/invalid-api-key') {
        setLoginError('La configuración de Firebase no es válida. Revisa la apiKey del proyecto.');
      } else if (error.code === 'auth/popup-closed-by-user') {
        setLoginError('La ventana de inicio de sesión se cerró antes de completar el acceso.');
      } else if (error.code === 'auth/popup-blocked') {
        setLoginError('El navegador bloqueó la ventana emergente. Por favor, permite las ventanas emergentes para este sitio.');
      } else if (error.code === 'auth/cancelled-popup-request') {
        // Ignore
      } else {
        setLoginError('Hubo un problema al iniciar sesión. Por favor, intenta de nuevo.');
      }
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setCurrentView('dashboard');
    } catch (error) {
      console.error('Logout error:', error);
    }
  };


  const goTo = (view: View) => {
    if (currentView === 'firing-curve' && view !== 'firing-curve' && !firingCurveGuard.check()) return;
    setCurrentView(view);
    if (!isDesktop) setShowFilters(false);
    if (!isDesktop) setIsSidebarOpen(false);
    if (view === 'create') {
      setSelectedGlazeId(null);
      setSelectedCopyIndex(null);
      setCreateNonce(nonce => nonce + 1);
    }
  };

  if (loading) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-4 bg-[#F5F5F5]">
        <Wordmark />
        <Loader2 className="h-6 w-6 animate-spin text-[#737373]" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-[#F5F5F5] px-4 py-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-sm rounded-3xl border border-[#E6E6E6] bg-[#FDFDFD] p-6 shadow-[0_4px_12px_rgba(0,0,0,0.035)] sm:p-8"
        >
          <Wordmark className="text-[17px]" />
          <h1 className="mt-8 text-[28px] font-bold leading-[34px] tracking-[-0.6px]">Repositorio de esmaltes</h1>
          <p className="mt-2 text-sm leading-5 text-[#6B6B6B]">Fórmulas, pruebas y cocciones del taller, en un solo lugar.</p>

          {loginError && (
            <div role="alert" className="mt-6 rounded-xl bg-[#FCE6E4] p-4 text-sm leading-5 text-[#C5221A]">
              {loginError}
            </div>
          )}

          <button
            onClick={handleLogin}
            className="mt-8 flex h-12 w-full items-center justify-center gap-3 rounded-full bg-[#1A1A1A] text-sm font-semibold text-white transition-colors hover:bg-black active:scale-[0.99]"
          >
            <svg viewBox="0 0 48 48" className="h-5 w-5 rounded-full bg-white p-[2px]" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/>
              <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/>
              <path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.9-6.2z"/>
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/>
            </svg>
            Continuar con Google
          </button>
          <p className="mt-4 text-center text-xs leading-4 text-[#737373]">Solo cuentas invitadas por un administrador.</p>
        </motion.div>
      </div>
    );
  }

  const navItems: { id: View; label: string; icon: typeof LayoutDashboard; roles?: UserRole[] }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'repository', label: 'Repositorio', icon: Database },
    { id: 'draft-tests', label: 'Borrador pruebas', icon: FileClock },
    { id: 'formuladas', label: 'Formulados', icon: Layers },
    { id: 'firing-curve', label: 'Curva de Cocción', icon: Flame },
    { id: 'create', label: 'Nueva Ficha', icon: PlusCircle },
    { id: 'admin', label: 'Administración', icon: Users, roles: ['admin'] },
    { id: 'settings', label: 'Inventario', icon: Settings },
  ];

  // Accesos de la barra inferior en móvil: lo que se usa a diario, al alcance
  // del pulgar. El resto vive en el menú lateral.
  const tabItems: { id: View; label: string; icon: typeof LayoutDashboard; primary?: boolean }[] = [
    { id: 'dashboard', label: 'Inicio', icon: LayoutDashboard },
    { id: 'repository', label: 'Repositorio', icon: Database },
    { id: 'create', label: 'Nueva', icon: Plus, primary: true },
    { id: 'draft-tests', label: 'Pruebas', icon: FileClock },
    { id: 'firing-curve', label: 'Curva', icon: Flame },
  ];

  const isListView = currentView === 'repository' || currentView === 'draft-tests' || currentView === 'formuladas' || currentView === 'inventory-alerts';
  const isTaskView = currentView === 'create' || currentView === 'detail';
  const showTabBar = !isDesktop && !isTaskView;
  const showTopBar = !isDesktop || !isSidebarOpen;

  const filteredNavItems = navItems.filter(item => !item.roles || (profile && item.roles.includes(profile.role)));
  const headerTitle = currentView === 'inventory-alerts'
    ? 'Inventario en alerta'
    : currentView === 'draft-tests'
      ? 'Borrador de pruebas'
      : navItems.find(i => i.id === currentView)?.label || 'Detalle';
  const pageSubtitle: Partial<Record<View, string>> = {
    dashboard: `Hola, ${(profile?.displayName || '').split(' ')[0] || 'bienvenido'}. Así está el taller hoy.`,
    admin: 'Usuarios, invitaciones y permisos.',
    settings: 'Niveles de stock de cada esmalte.',
    'firing-curve': 'Programas de bizcochado y esmalte.',
  };

  const listProps = {
    searchQuery,
    onSearchChange: setSearchQuery,
    filtersOpen: showFilters,
    onToggleFilters: () => setShowFilters(open => !open),
    title: headerTitle,
    profile,
    onSelect: (id: string, copyIndex?: number | null) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('detail'); },
    onEdit: (id: string, copyIndex?: number | null) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); },
  };

  return (
    <div className="min-h-dvh w-full bg-[#F5F5F5] text-[#1A1A1A]">
      <AnimatePresence>
        {isSidebarOpen && !isDesktop && (
          <motion.button
            key="shade"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 z-40 cursor-default bg-black/25"
            aria-label="Cerrar navegación"
          />
        )}
      </AnimatePresence>

      {/* Navegación lateral: fija en escritorio, cajón en móvil */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[272px] max-w-[85vw] flex-col border-r border-[#E6E6E6] bg-[#FDFDFD] px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] transition-transform duration-200 ease-out motion-reduce:transition-none lg:w-[248px]',
          isSidebarOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Navegación"
        aria-hidden={!isSidebarOpen}
        inert={!isSidebarOpen ? true : undefined}
      >
        <div className="mb-7 ml-2 mr-0.5 flex items-center justify-between gap-2">
          <Wordmark />
          <button
            onClick={() => setIsSidebarOpen(false)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-[#F2F2F2]"
            aria-label="Cerrar navegación"
          >
            <X size={20} strokeWidth={1.7} />
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto" aria-label="Navegación principal">
          {filteredNavItems.map((item) => {
            const active = currentView === item.id || (item.id === 'repository' && currentView === 'detail');
            return (
              <button
                key={item.id}
                onClick={() => goTo(item.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex h-12 w-full shrink-0 items-center gap-3 rounded-xl px-3 text-left text-sm leading-5 transition-colors hover:bg-[#F9EEE2]',
                  active && 'bg-[#F9EEE2] font-bold',
                )}
              >
                <item.icon size={22} strokeWidth={1.7} className={cn('shrink-0', active && 'text-[#EE3B2B]')} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="mt-4 flex items-center gap-3 border-t border-[#E6E6E6] px-2 pt-4">
          {profile?.photoURL ? (
            <img src={profile.photoURL} className="h-9 w-9 shrink-0 rounded-full object-cover" alt="" referrerPolicy="no-referrer" />
          ) : (
            <Initial name={profile?.displayName} className="h-9 w-9 text-sm" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium leading-5">{profile?.displayName}</p>
            <p className="truncate text-xs leading-4 text-[#737373]">
              {profile ? ROLE_LABELS[profile.role] ?? profile.role : ''}
              <span className="ml-1.5 font-mono text-[10px] text-[#A3A3A3]">v{__BUILD_SHA__}</span>
            </p>
          </div>
          <button onClick={handleLogout} aria-label="Cerrar sesión" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#6B6B6B] hover:bg-[#F2F2F2] hover:text-[#C5221A]">
            <LogOut size={19} strokeWidth={1.7} />
          </button>
        </div>
      </aside>

      <div className={cn('min-h-dvh transition-[padding] duration-200 motion-reduce:transition-none', isDesktop && isSidebarOpen && 'lg:pl-[248px]')}>
        {showTopBar && (
          <div className="sticky top-0 z-30 border-b border-transparent bg-[#F5F5F5]/90 pt-[env(safe-area-inset-top)] backdrop-blur-md supports-[backdrop-filter]:bg-[#F5F5F5]/80">
            <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between px-4 sm:px-5 lg:px-8">
              <button onClick={() => goTo('dashboard')} className="-ml-1 rounded-lg px-1" aria-label="Ir al inicio">
                <Wordmark />
              </button>
              <button
                onClick={() => setIsSidebarOpen(true)}
                className="-mr-2.5 flex h-11 w-11 items-center justify-center rounded-full hover:bg-[#EAEAEA]"
                aria-label="Abrir navegación"
              >
                <Menu size={22} strokeWidth={1.7} />
              </button>
            </div>
          </div>
        )}

        <main
          className={cn(
            'mx-auto w-full max-w-[1280px] px-3 pt-2 sm:px-5 lg:px-8 lg:pt-8',
            showTabBar ? 'pb-[calc(6rem+env(safe-area-inset-bottom))]' : 'pb-[max(2rem,env(safe-area-inset-bottom))] lg:pb-14',
          )}
        >
          {!isListView && !isTaskView && (
            <PageHeader title={headerTitle} subtitle={pageSubtitle[currentView]} className="px-1 lg:px-0" />
          )}
          <AnimatePresence mode="wait">
            <motion.div
              key={`${currentView}-${selectedGlazeId ?? 'new'}-${createNonce}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              onAnimationStart={() => window.scrollTo({ top: 0 })}
            >
              <Suspense
                fallback={
                  <div className="flex justify-center py-20">
                    <Loader2 className="h-6 w-6 animate-spin text-[#737373]" />
                  </div>
                }
              >
              {currentView === 'dashboard' && (
                <Dashboard
                  profile={profile}
                  onNavigate={(view, id) => {
                    setCurrentView(view as View);
                    if (id) setSelectedGlazeId(id);
                  }}
                />
              )}
              {currentView === 'repository' && <GlazeList {...listProps} statusScope={['published']} />}
              {currentView === 'draft-tests' && <GlazeList {...listProps} statusScope={['draft', 'pending']} showStatusFilter />}
              {currentView === 'formuladas' && <GlazeList {...listProps} statusScope={['validated']} />}
              {currentView === 'inventory-alerts' && <GlazeList {...listProps} highlightInventoryAlerts />}
              {currentView === 'create' && (
                <GlazeForm
                  glazeId={selectedGlazeId}
                  initialCopyIndex={selectedCopyIndex}
                  onCancel={() => setCurrentView('repository')}
                  onSuccess={(status) => {
                    setSelectedCopyIndex(null);
                    if (status === 'validated') {
                      setCurrentView('formuladas');
                    } else if (status === 'draft' || status === 'pending') {
                      setCurrentView('draft-tests');
                    } else {
                      setCurrentView('repository');
                    }
                  }}
                  onDelete={() => { setSelectedCopyIndex(null); setCurrentView('repository'); }}
                  canDeleteGlaze={profile?.role === 'admin'}
                />
              )}
              {currentView === 'detail' && selectedGlazeId && (
                <GlazeDetail
                  id={selectedGlazeId}
                  initialCopyIndex={selectedCopyIndex}
                  profile={profile}
                  onEdit={(copyIndex) => { setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); }}
                  onBack={() => { setSelectedCopyIndex(null); setCurrentView('repository'); }}
                />
              )}
              {currentView === 'admin' && <AdminPanel />}
              {currentView === 'settings' && <SettingsPanel />}
              {currentView === 'firing-curve' && <FiringCurveView />}
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {showTabBar && (
        <nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E6E6E6] bg-[#FDFDFD]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
          aria-label="Accesos rápidos"
        >
          <div className="mx-auto grid h-16 max-w-md grid-cols-5 px-1">
            {tabItems.map((item) => {
              const active = currentView === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => goTo(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className="flex min-w-0 flex-col items-center justify-center gap-1 text-[11px] leading-none text-[#6B6B6B]"
                >
                  {item.primary ? (
                    <span className="-mt-1 flex h-10 w-10 items-center justify-center rounded-full bg-[#1A1A1A] text-white shadow-[0_4px_12px_rgba(0,0,0,0.18)]">
                      <item.icon size={22} strokeWidth={2} />
                    </span>
                  ) : (
                    <span className={cn('flex h-8 w-12 items-center justify-center rounded-full transition-colors', active && 'bg-[#F9EEE2] text-[#EE3B2B]')}>
                      <item.icon size={21} strokeWidth={1.7} />
                    </span>
                  )}
                  <span className={cn('truncate', active && 'font-bold text-[#1A1A1A]')}>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}
