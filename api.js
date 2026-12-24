// Dialogue avec les serveurs Atlantic (API « Magellan » de l'app Cozytouch, non officielle).
const API = 'https://apis.groupe-atlantic.com';
// Identifiant public de l'app Cozytouch, le même pour tous ses utilisateurs.
const CLIENT = 'Q3RfMUpWeVRtSUxYOEllZkE3YVVOQmpGblpVYToyRWNORHpfZHkzNDJVSnFvMlo3cFNKTnZVdjBh';
const KEY = 'clim.session';

export class LoginNeeded extends Error {}

let session = null;
try { session = JSON.parse(localStorage.getItem(KEY)); } catch { /* stockage indisponible */ }

function save(value) {
  session = value;
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch { /* la session reste en mémoire */ }
}

async function send(path, options) {
  try {
    return await fetch(API + path, { ...options, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) });
  } catch {
    throw new Error('Serveur Atlantic injoignable. Vérifie ta connexion.');
  }
}

async function token(fields) {
  const res = await send('/users/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + CLIENT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (body.error === 'invalid_grant') throw new LoginNeeded('E-mail ou mot de passe refusé.');
  if (!res.ok || !body.access_token) throw new Error(`Connexion impossible (erreur ${res.status}).`);
  save({
    access: body.access_token,
    refresh: body.refresh_token || null,
    until: Date.now() + ((body.expires_in || 3600) - 60) * 1000,
  });
}

export const connected = () => session !== null;
export const logout = () => save(null);
export const login = (email, password) => token({
  grant_type: 'password',
  scope: 'openid device_' + Math.floor(Date.now() / 1000),
  username: 'GA-PRIVATEPERSON/' + email.trim(),
  password,
});

let renewing = null;
function renew() {
  renewing ??= (async () => {
    try {
      if (!session?.refresh) throw new LoginNeeded();
      await token({ grant_type: 'refresh_token', refresh_token: session.refresh });
    } catch (error) {
      if (!(error instanceof LoginNeeded)) throw error;
      save(null);
      throw new LoginNeeded('Ta session a expiré, reconnecte-toi.');
    } finally {
      renewing = null;
    }
  })();
  return renewing;
}

async function call(path, body) {
  for (let attempt = 0; ; attempt++) {
    if (!session) throw new LoginNeeded('');
    if (Date.now() > session.until) await renew();
    const res = await send('/magellan' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + session.access, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (res.status === 401 && attempt === 0) { await renew(); continue; }
    if (res.status === 401) { save(null); throw new LoginNeeded('Ta session a expiré, reconnecte-toi.'); }
    if (res.status === 429) throw new Error('Trop de demandes. Atlantic demande de patienter quelques minutes.');
    if (!res.ok) throw new Error(`Atlantic a répondu par une erreur (${res.status}).`);
    return res.json();
  }
}

export async function devices() {
  const answer = await call('/cozytouch/setupviewv2');
  return [answer].flat().flatMap((setup) => setup.devices || []);
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Écrit une valeur, puis attend que la clim l'ait bien prise en compte. */
export async function write(deviceId, capabilityId, value) {
  const id = await call('/executions/writecapability', { deviceId, capabilityId, value });
  for (let i = 0; i < 12; i++) {
    const { state } = await call('/executions/' + encodeURIComponent(id));
    if (state === 3) return;
    if (state !== 1 && state !== 2) throw new Error('La clim a refusé la commande.');
    await pause(1000);
  }
  throw new Error("La clim n'a pas confirmé la commande.");
}
