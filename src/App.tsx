import { useState, useEffect, lazy, Suspense } from 'react';
import { auth, db, googleProvider } from './lib/firebase';
import { onAuthStateChanged, signInWithPopup, signOut, User as FirebaseUser } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp, deleteDoc } from 'firebase/firestore';
import { UserProfile, UserRole } from './types';
import { motion, AnimatePresence } from 'motion/react';
import { 
  LayoutDashboard, 
  Database, 
  PlusCircle, 
  Users, 
  Settings, 
  LogOut, 
  Search, 
  Filter, 
  FileClock,
  Flame,
  Layers,
  ChevronRight,
  Menu,
  X,
  Loader2
} from 'lucide-react';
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

const FILTER_OPTIONS = {
  colors: ['Blanco', 'Negro', 'Azul', 'Rojo', 'Amarillo', 'Verde', 'Naranja', 'Morado', 'Marrón', 'Gris', 'Transparente'],
  finishes: ['Brillante', 'Mate', 'Satinado', 'Metálico', 'Opaco', 'Translúcido', 'Transparente', 'Cristalino', 'Texturizado'],
  textures: ['Liso', 'Sedoso', 'Rugoso', 'Arenoso', 'Moteado', 'Craquelado', 'Lava / volcánico', 'Piel de naranja', 'Escurrido controlado'],
  families: ['Borosilicato', 'Feldespático', 'Litio', 'Zinc', 'Magnesio', 'Cenizas', 'Alta alúmina', 'Baja expansión'],
  statuses: [
    { value: 'published', label: 'Publicado' },
    { value: 'validated', label: 'Formulado' },
    { value: 'pending', label: 'En Pruebas' },
    { value: 'draft', label: 'Borrador' }
  ]
};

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
  const [currentView, setCurrentView] = useState<View>('dashboard');
  const [selectedGlazeId, setSelectedGlazeId] = useState<string | null>(null);
  const [selectedCopyIndex, setSelectedCopyIndex] = useState<number | null>(null);
  // Se incrementa al pedir una ficha nueva para remontar GlazeForm. Sin esto la
  // vista "create" → "create" reutiliza la instancia y el id de la ficha creada
  // anteriormente, que el siguiente guardado sobrescribiría.
  const [createNonce, setCreateNonce] = useState(0);
  const [isDesktop, setIsDesktop] = useState(() => window.innerWidth >= 1024);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => window.innerWidth >= 1024);
  
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilters, setActiveFilters] = useState<GlazeFilters>({});
  const [pendingFilters, setPendingFilters] = useState<GlazeFilters>({});
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);

  const [loginError, setLoginError] = useState<string | null>(null);

  // Deep-link por hash (#/firing-curve, #/repository, ...)
  useEffect(() => {
    const target = viewFromHash(window.location.hash);
    if (target && target !== 'detail') setCurrentView(target);
  }, []);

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

  const toggleFilterMenu = () => {
    setIsFilterMenuOpen((prev) => {
      const next = !prev;
      if (next) {
        setPendingFilters(activeFilters);
      }
      return next;
    });
  };

  const updatePendingFilter = (key: keyof GlazeFilters, value: string) => {
    setPendingFilters((prev) => {
      const next = { ...prev };
      if (value) {
        next[key] = value;
      } else {
        delete next[key];
      }
      return next;
    });
  };

  const applyFilters = () => {
    setActiveFilters(pendingFilters);
    setIsFilterMenuOpen(false);
  };

  if (loading) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#F7F7F5]">
        <Loader2 className="h-8 w-8 animate-spin text-[#2D3436]" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-[#F7F7F5] px-4 py-8">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md space-y-8 rounded-[24px] bg-white p-6 shadow-sm sm:p-10"
        >
          <div className="text-center">
            <h1 className="font-sans text-3xl font-semibold tracking-tight text-[#2D3436]">
              Repositorio de Esmaltes
            </h1>
            <p className="mt-2 text-sm text-[#636E72]">
              Accede a tu laboratorio cerámico digital
            </p>
          </div>

          {loginError && (
            <div className="rounded-xl bg-red-50 p-4 text-center text-xs font-medium text-red-600">
              {loginError}
            </div>
          )}

          <button
            onClick={handleLogin}
            className="flex w-full items-center justify-center gap-3 rounded-xl bg-[#2D3436] py-3.5 text-sm font-medium text-white transition-all hover:bg-[#000] active:scale-[0.98]"
          >
            <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="h-5 w-5" alt="Google" />
            Continuar con Google
          </button>
        </motion.div>
      </div>
    );
  }

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'repository', label: 'Repositorio', icon: Database },
    { id: 'draft-tests', label: 'Borrador pruebas', icon: FileClock },
    { id: 'formuladas', label: 'Formulados', icon: Layers },
    { id: 'firing-curve', label: 'Curva de Cocción', icon: Flame },
    { id: 'create', label: 'Nueva Ficha', icon: PlusCircle },
    { id: 'admin', label: 'Administración', icon: Users, roles: ['admin'] as UserRole[] },
    { id: 'settings', label: 'Inventario', icon: Settings },
  ];

  const isListView = currentView === 'repository' || currentView === 'draft-tests' || currentView === 'formuladas' || currentView === 'inventory-alerts';

  const filteredNavItems = navItems.filter(item => !item.roles || (profile && item.roles.includes(profile.role)));
  const headerTitle = currentView === 'inventory-alerts'
    ? 'Inventario en Alerta'
    : currentView === 'firing-curve'
      ? 'Curva de Cocción'
      : navItems.find(i => i.id === currentView)?.label || 'Detalle';

  return (
    <div className="flex h-dvh w-full bg-[#F7F7F5] text-[#2D3436]">
      {isSidebarOpen && (
        <button
          onClick={() => setIsSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/30 lg:hidden"
          aria-label="Cerrar menú"
        />
      )}
      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-[280px] flex-col border-r border-[#E4E4E2] bg-white transition-transform duration-300 ease-in-out lg:relative lg:z-0",
          isSidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
          !isSidebarOpen && "lg:w-20",
          isSidebarOpen && "lg:w-[280px]"
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between px-6 lg:h-20">
          {(isSidebarOpen || isDesktop) && (
            <span className="font-sans text-lg font-semibold tracking-tight">Esmaltes.</span>
          )}
          <button 
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-[#F4F4F2]"
            aria-label={isSidebarOpen ? 'Cerrar menú' : 'Abrir menú'}
          >
            {isSidebarOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {filteredNavItems.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                if (currentView === 'firing-curve' && item.id !== 'firing-curve' && !firingCurveGuard.check()) {
                  return;
                }
                setCurrentView(item.id as View);
                if (!isDesktop) setIsSidebarOpen(false);
                if (item.id === 'create') {
                  setSelectedGlazeId(null);
                  setSelectedCopyIndex(null);
                  setCreateNonce(nonce => nonce + 1);
                }
              }}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium transition-all",
                currentView === item.id 
                  ? "bg-[#F4F4F2] text-[#2D3436]" 
                  : "text-[#636E72] hover:bg-[#F7F7F5] hover:text-[#2D3436]"
              )}
            >
              <item.icon size={20} className={cn(currentView === item.id ? "text-[#2D3436]" : "text-[#8a168a]")} />
              {(isSidebarOpen || isDesktop) && <span>{item.label}</span>}
            </button>
          ))}
        </nav>

        <div className="border-t border-[#E4E4E2] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className={cn("flex items-center gap-3", !isSidebarOpen && "justify-center lg:justify-center")}>
            <img 
              src={profile?.photoURL || "https://picsum.photos/seed/user/40/40"} 
              className="h-9 w-9 rounded-full object-cover ring-2 ring-[#F4F4F2]" 
              alt="Profile" 
            />
            {(isSidebarOpen || isDesktop) && (
              <div className="flex-1 overflow-hidden">
                <p className="truncate text-sm font-medium">{profile?.displayName}</p>
                <p className="truncate text-xs text-[#636E72] capitalize">{profile?.role}</p>
                <p className="font-mono text-[10px] text-[#B4B4B0] lg:hidden">v{__BUILD_SHA__}</p>
              </div>
            )}
            {(isSidebarOpen || isDesktop) && (
              <button onClick={handleLogout} aria-label="Cerrar sesión" className="flex h-10 w-10 items-center justify-center rounded-lg text-[#636E72] hover:bg-[#F4F4F2] hover:text-red-500">
                <LogOut size={18} />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        <header className="sticky top-0 z-20 border-b border-[#E4E4E2] bg-white/80 backdrop-blur-md">
          <div className="flex h-14 items-center justify-between gap-3 px-3 sm:px-4 lg:h-20 lg:px-8">
          <div className="flex min-w-0 items-center gap-1 sm:gap-3">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-[#F4F4F2] lg:hidden"
              aria-label="Abrir menú"
            >
              <Menu size={20} />
            </button>
            <h2 className="truncate text-base font-semibold tracking-tight lg:text-xl">{headerTitle}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-4">
            <div className="relative hidden md:block">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a168a]" />
              <input 
                type="text" 
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar esmaltes..." 
                className="h-10 w-64 rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] pl-10 pr-4 text-sm outline-none transition-all focus:border-[#2D3436] focus:bg-white"
              />
            </div>
            <button 
              onClick={toggleFilterMenu}
              className={cn(
                "flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition-all relative sm:px-4",
                !isListView && "max-md:hidden",
                isFilterMenuOpen || Object.keys(activeFilters).length > 0 
                  ? "border-[#2D3436] bg-[#2D3436] text-white" 
                  : "border-[#E4E4E2] hover:bg-[#F7F7F5] bg-white text-[#2D3436]"
              )}
            >
              <Filter size={16} />
              Filtros
              {Object.keys(activeFilters).length > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-[9px] font-bold text-white">
                  {Object.keys(activeFilters).length}
                </span>
              )}
            </button>
            <AnimatePresence>
              {isFilterMenuOpen && (
                <button
                  key="filters-backdrop"
                  type="button"
                  aria-label="Cerrar filtros"
                  onClick={() => setIsFilterMenuOpen(false)}
                  className="fixed inset-0 z-40 h-dvh w-screen cursor-default bg-black/20 md:hidden"
                />
              )}
              {isFilterMenuOpen && (
                <motion.div 
                  key="filters-panel"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  className="fixed inset-x-3 top-16 z-50 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-[24px] border border-[#E4E4E2] bg-white p-5 shadow-xl md:absolute md:inset-x-auto md:right-8 md:top-20 md:max-h-none md:w-80 md:overflow-visible md:p-6"
                >
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-semibold tracking-tight">Filtros Activos</h3>
                    <button onClick={() => setIsFilterMenuOpen(false)} aria-label="Cerrar filtros" className="-mr-2 flex h-10 w-10 items-center justify-center text-[#8a168a] hover:text-[#2D3436]">
                      <X size={18} />
                    </button>
                  </div>

                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Color</label>
                      <select 
                        value={pendingFilters.color || ''}
                        onChange={(e) => updatePendingFilter('color', e.target.value)}
                        className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-sm outline-none focus:border-[#2D3436]"
                      >
                        <option value="">Cualquier Color</option>
                        {FILTER_OPTIONS.colors.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Acabado</label>
                      <select 
                        value={pendingFilters.finish || ''}
                        onChange={(e) => updatePendingFilter('finish', e.target.value)}
                        className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-sm outline-none focus:border-[#2D3436]"
                      >
                        <option value="">Cualquier Acabado</option>
                        {FILTER_OPTIONS.finishes.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Textura</label>
                      <select 
                        value={pendingFilters.texture || ''}
                        onChange={(e) => updatePendingFilter('texture', e.target.value)}
                        className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-sm outline-none focus:border-[#2D3436]"
                      >
                        <option value="">Cualquier Textura</option>
                        {FILTER_OPTIONS.textures.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Familia Química</label>
                      <select 
                        value={pendingFilters.chemicalFamily || ''}
                        onChange={(e) => updatePendingFilter('chemicalFamily', e.target.value)}
                        className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-sm outline-none focus:border-[#2D3436]"
                      >
                        <option value="">Cualquier Familia</option>
                        {FILTER_OPTIONS.families.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#8a168a]">Estado</label>
                      <select 
                        value={pendingFilters.status || ''}
                        onChange={(e) => updatePendingFilter('status', e.target.value)}
                        className="w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] px-3 py-2.5 text-sm outline-none focus:border-[#2D3436]"
                      >
                        <option value="">Todos los Registros</option>
                        {FILTER_OPTIONS.statuses.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </select>
                    </div>
                  </div>

                  <div className="mt-6 border-t border-[#F4F4F2] pt-4">
                    <div className="flex items-center gap-2">
                    <button 
                      onClick={applyFilters}
                      className="flex-1 rounded-xl bg-[#2D3436] py-2.5 text-sm font-medium text-white hover:bg-[#000] transition-all"
                    >
                      Aplicar
                    </button>
                     <button 
                      onClick={() => {
                        setPendingFilters({});
                        setActiveFilters({});
                      }}
                      className="flex-1 rounded-xl py-2.5 text-sm font-medium text-[#636E72] hover:bg-[#F4F4F2] transition-all"
                    >
                      Limpiar Filtros
                    </button>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          </div>
          {isListView && (
            <div className="px-3 pb-3 sm:px-4 md:hidden">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a168a]" />
                <input
                  type="search"
                  enterKeyHint="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar por nombre, código o color..."
                  aria-label="Buscar esmaltes"
                  className="h-11 w-full rounded-xl border border-[#E4E4E2] bg-[#F7F7F5] pl-10 pr-4 text-sm outline-none transition-all focus:border-[#2D3436] focus:bg-white"
                />
              </div>
            </div>
          )}
        </header>

        <div className="p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-4 lg:p-8">
          <AnimatePresence mode="wait">
            <motion.div
              key={`${currentView}-${selectedGlazeId ?? 'new'}-${createNonce}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              <Suspense
                fallback={
                  <div className="flex justify-center py-20">
                    <Loader2 className="h-6 w-6 animate-spin text-[#2D3436]" />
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
              {currentView === 'repository' && (
                <GlazeList 
                  searchQuery={searchQuery}
                  activeFilters={activeFilters}
                  statusScope={['published']}
                  profile={profile}
                  onSelect={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('detail'); }} 
                  onEdit={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); }}
                />
              )}
              {currentView === 'draft-tests' && (
                <GlazeList 
                  searchQuery={searchQuery}
                  activeFilters={activeFilters}
                  statusScope={['draft', 'pending']}
                  showStatusFilter
                  profile={profile}
                  onSelect={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('detail'); }} 
                  onEdit={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); }}
                />
              )}
              {currentView === 'formuladas' && (
                <GlazeList
                  searchQuery={searchQuery}
                  activeFilters={activeFilters}
                  statusScope={['validated']}
                  profile={profile}
                  onSelect={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('detail'); }}
                  onEdit={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); }}
                />
              )}
              {currentView === 'inventory-alerts' && (
                <GlazeList
                  searchQuery={searchQuery}
                  activeFilters={activeFilters}
                  highlightInventoryAlerts
                  profile={profile}
                  onSelect={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('detail'); }}
                  onEdit={(id, copyIndex) => { setSelectedGlazeId(id); setSelectedCopyIndex(copyIndex ?? null); setCurrentView('create'); }}
                />
              )}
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
        </div>
      </main>

      {/* Identificador de build. Si un arreglo parece no tener efecto, este
          código dice si el navegador tiene la versión desplegada o una copia
          cacheada anterior. */}
      <div className="pointer-events-none fixed bottom-1 right-2 z-20 hidden select-none font-mono text-[10px] text-[#B4B4B0] lg:block">
        v{__BUILD_SHA__}
      </div>
    </div>
  );
}
