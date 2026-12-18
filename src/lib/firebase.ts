import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '@/firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// `initializeFirestore` con caché persistente: las fichas se siguen leyendo sin
// conexión y la app no depende de la red para pintar el repositorio. Debe
// ejecutarse antes de cualquier `getFirestore` sobre la misma app, por eso
// vive aquí y no en un componente.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// Storage se resuelve de forma perezosa y su librería (~30 kB comprimidos) se
// descarga solo al subir una foto, no al abrir la app. Si el proyecto no lo
// tiene habilitado, `getStorage` lanzaría y, con este envoltorio, la
// excepción queda atrapada y `uploadGlazeImage` cae al data-URL local.
type StorageModule = typeof import('firebase/storage');
let cachedStorage: Promise<{ storage: ReturnType<StorageModule['getStorage']>; mod: StorageModule } | null> | undefined;
export function getGlazeStorage() {
  if (cachedStorage === undefined) {
    cachedStorage = import('firebase/storage')
      .then((mod) => ({ storage: mod.getStorage(app), mod }))
      .catch((error) => {
        console.warn('Firebase Storage no disponible, las imágenes se guardarán incrustadas:', error);
        return null;
      });
  }
  return cachedStorage;
}

export const googleProvider = new GoogleAuthProvider();

// Verificación de conectividad en el arranque. Silenciosa a propósito: si el
// proyecto no está accesible no debe romper la carga de la app.
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch {
    // Sin conexión o sin permisos: la app sigue funcionando con la caché local.
  }
}
testConnection();
