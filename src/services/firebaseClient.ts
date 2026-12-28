import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import { firebaseConfig } from '../config.js';

export function isOnlineMode(): boolean {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.apiKey.trim().length > 0);
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedSecondaryAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!isOnlineMode()) {
    throw new Error('Firebase tidak aktif (Mode Lokal).');
  }
  if (!cachedApp) {
    cachedApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  return cachedApp;
}

export function getFirebaseAuth(): Auth {
  if (!cachedAuth) {
    cachedAuth = getAuth(getFirebaseApp());
  }
  return cachedAuth;
}

/**
 * Secondary Auth instance used solely by Admin when creating teacher login accounts
 * via createUserWithEmailAndPassword, preventing the Admin's primary session from being replaced.
 */
export function getSecondaryFirebaseAuth(): Auth {
  if (!isOnlineMode()) {
    throw new Error('Firebase tidak aktif (Mode Lokal).');
  }
  if (!cachedSecondaryAuth) {
    const existing = getApps().find((app) => app.name === 'fh-admin-user-provisioner');
    const secondaryApp =
      existing || initializeApp(firebaseConfig, 'fh-admin-user-provisioner');
    cachedSecondaryAuth = getAuth(secondaryApp);
  }
  return cachedSecondaryAuth;
}

export function getFirebaseDb(): Firestore {
  if (!cachedDb) {
    const app = getFirebaseApp();
    try {
      // Force HTTP long-polling so Firestore does not stall for 10s on persistent
      // WebChannel streams behind proxies, iframes, or restricted school Wi-Fi networks.
      cachedDb = initializeFirestore(app, {
        experimentalForceLongPolling: true,
        experimentalLongPollingOptions: {
          timeoutSeconds: 15,
        },
      });
    } catch {
      // Fallback if Firestore was already initialized on this app instance (e.g., hot reload)
      cachedDb = getFirestore(app);
    }
  }
  return cachedDb;
}
