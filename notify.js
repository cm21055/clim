// Notifications : l'iPhone s'inscrit auprès du service de surveillance (dossier service/).
import { pass } from './api.js';

// Adresse du service Cloudflare. À reporter aussi dans connect-src, dans index.html.
const SERVICE = 'https://clim.myworkerclim.workers.dev';
const KEY = 'clim.notify'; // adresse d'envoi inscrite, tant que les notifications sont actives

const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const save = (value) => { try { if (value) localStorage.setItem(KEY, value); else localStorage.removeItem(KEY); } catch { /* tant pis */ } };

export const offered = () => SERVICE !== '';
export const active = () => Boolean(saved()) && globalThis.Notification?.permission === 'granted';

async function call(path, body) {
  let res;
  try {
    res = await fetch(SERVICE + path, { ...(body && { method: 'POST', body: JSON.stringify(body) }), cache: 'no-store', signal: AbortSignal.timeout(40000) });
  } catch { throw new Error('Service de notifications injoignable. Réessaie dans un instant.'); }
  if (res.status === 403) throw new Error("Le service n'utilise pas le même compte Cozytouch que l'app.");
  if (res.status === 503) throw new Error("Le service n'a pas encore vu ta clim. Réessaie dans cinq minutes.");
  if (!res.ok) throw new Error(`Le service de notifications a répondu par une erreur (${res.status}).`);
  return res.json();
}

async function register(welcome) {
  const worker = await navigator.serviceWorker.ready;
  let phone = await worker.pushManager.getSubscription();
  if (!phone) {
    const { key } = await call('/key');
    const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    phone = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  }
  if (!welcome && phone.endpoint === saved()) return;
  await call('/subscribe', { phone: phone.toJSON(), token: await pass(), replaces: saved(), welcome });
  save(phone.endpoint);
}

export async function enable() {
  if (!('PushManager' in globalThis) || !('Notification' in globalThis)) {
    throw new Error("Les notifications ne marchent que depuis l'app ajoutée à l'écran d'accueil.");
  }
  // iOS n'affiche la demande que si elle suit directement l'appui.
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error("Notifications refusées. Autorise-les dans Réglages, Notifications, Clim.");
  }
  await register(true);
}

/** À l'ouverture : l'iPhone change parfois d'adresse d'envoi, on la remet à jour. */
export async function renew() {
  if (offered() && active()) await register(false);
}

export async function disable() {
  const endpoint = saved();
  save(null);
  const worker = await navigator.serviceWorker.ready;
  await (await worker.pushManager.getSubscription())?.unsubscribe();
  await call('/unsubscribe', { endpoint });
}
