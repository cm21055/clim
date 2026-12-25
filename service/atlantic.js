// Lecture seule : ce fichier ne contient volontairement aucune commande vers la clim.
const API = 'https://apis.groupe-atlantic.com';
// Identifiant public de l'app Cozytouch, le même pour tous ses utilisateurs.
const CLIENT = 'Q3RfMUpWeVRtSUxYOEllZkE3YVVOQmpGblpVYToyRWNORHpfZHkzNDJVSnFvMlo3cFNKTnZVdjBh';

/** Atlantic refuse les identifiants ou la session. */
export class Denied extends Error {}

export async function login(email, password) {
  const res = await fetch(API + '/users/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + CLIENT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      scope: 'openid device_' + Math.floor(Date.now() / 1000),
      username: 'GA-PRIVATEPERSON/' + email.trim(),
      password,
    }),
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => ({}));
  if (body.error === 'invalid_grant') throw new Denied('identifiants refusés');
  if (!res.ok || !body.access_token) throw new Error(`connexion impossible (${res.status})`);
  return { access: body.access_token, until: Date.now() + ((body.expires_in || 3600) - 60) * 1000 };
}

export async function devices(access) {
  const res = await fetch(API + '/magellan/cozytouch/setupviewv2', {
    headers: { Authorization: 'Bearer ' + access },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401) throw new Denied('session refusée');
  if (!res.ok) throw new Error(`lecture impossible (${res.status})`);
  return [await res.json()].flat().flatMap((setup) => setup.devices || []);
}
