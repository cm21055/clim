// Notifications web chiffrées (RFC 8291) et signées (VAPID, RFC 8292), sans dépendance.
const text = new TextEncoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', namedCurve: 'P-256' };

export const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const decode = (value) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const join = (...parts) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};

/** Les clés qui identifient ce service auprès d'Apple : créées une fois, puis conservées. */
export async function createKeys() {
  const pair = await crypto.subtle.generateKey(SIGN, true, ['sign', 'verify']);
  return {
    secret: await crypto.subtle.exportKey('jwk', pair.privateKey),
    shared: encode(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

async function stretch(secret, salt, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

async function seal({ p256dh, auth }, message) {
  const theirs = decode(p256dh);
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const peer = await crypto.subtle.importKey('raw', theirs, EC, false, []);
  const common = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256);
  const secret = await stretch(common, decode(auth), join(text.encode('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await stretch(secret, salt, text.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await stretch(secret, salt, text.encode('Content-Encoding: nonce\0'), 12);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(text.encode(message), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, new Uint8Array(body));
}

async function pass(keys, endpoint, contact) {
  const part = (value) => encode(text.encode(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact };
  const content = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const key = await crypto.subtle.importKey('jwk', keys.secret, SIGN, false, ['sign']);
  const mark = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text.encode(content));
  return `vapid t=${content}.${encode(mark)}, k=${keys.shared}`;
}

/** Envoie un message à un téléphone et renvoie le code de réponse de son service de notifications. */
export async function push(keys, contact, { endpoint, keys: phone }, message) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: await pass(keys, endpoint, contact),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '14400',
      Urgency: 'high',
    },
    body: await seal(phone, JSON.stringify(message)),
    signal: AbortSignal.timeout(15000),
  });
  await res.body?.cancel();
  return res.status;
}
