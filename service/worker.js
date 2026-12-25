// Surveille la clim toutes les cinq minutes et prévient l'iPhone. Il lit son état, sans jamais la commander.
import { DurableObject } from 'cloudflare:workers';
import { Denied, devices, login } from './atlantic.js';
import { createKeys, decode, push } from './push.js';
import { blind, judge } from './rules.js';

const HOUR = 3600000;
const PHONES = 10;
// Seuls services de notifications acceptés : Apple, Google, Mozilla.
const SERVICES = /(^|\.)push\.apple\.com$|^fcm\.googleapis\.com$|^updates\.push\.services\.mozilla\.com$/;

const watch = (env) => env.WATCH.get(env.WATCH.idFromName('clim'));

export default {
  scheduled: (event, env) => watch(env).check(),

  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;
    if (route === 'GET /') {
      return new Response(await watch(env).status(), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    const headers = { 'Access-Control-Allow-Origin': new URL(env.APP).origin, 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (route === 'GET /key') return Response.json({ key: await watch(env).key() }, { headers });
    if (route === 'POST /subscribe' || route === 'POST /unsubscribe') {
      const body = await request.json().catch(() => null);
      const status = await (route === 'POST /subscribe' ? watch(env).subscribe(body) : watch(env).unsubscribe(body));
      return Response.json({}, { status, headers });
    }
    return new Response(null, { status: 404 });
  },
};

const valid = (phone) => {
  try {
    const { protocol, hostname, port } = new URL(phone.endpoint);
    return protocol === 'https:' && !port && SERVICES.test(hostname) && phone.endpoint.length < 1000
      && decode(phone.keys.p256dh).length === 65 && decode(phone.keys.auth).length === 16;
  } catch { return false; }
};

export class Watch extends DurableObject {
  get = async (key, other) => (await this.ctx.storage.get(key)) ?? other;
  put = (key, value) => this.ctx.storage.put(key, value);

  async keys() {
    return this.ctx.blockConcurrencyWhile(async () => {
      const keys = await this.get('keys') ?? await createKeys();
      await this.put('keys', keys);
      return keys;
    });
  }
  async key() { return (await this.keys()).shared; }

  async read() {
    let session = await this.get('session');
    for (let attempt = 0; ; attempt++) {
      if (!session || Date.now() > session.until) {
        session = await login(this.env.COZYTOUCH_EMAIL, this.env.COZYTOUCH_PASSWORD);
        await this.put('session', session);
        attempt = 1;
      }
      try { return await devices(session.access); } catch (error) {
        if (!(error instanceof Denied) || attempt) throw error;
        session = null; // session périmée plus tôt que prévu : on en ouvre une autre, une seule fois
      }
    }
  }

  async check() {
    const at = Date.now();
    if (!this.env.COZYTOUCH_EMAIL || !this.env.COZYTOUCH_PASSWORD) return this.put('last', { at, state: 'missing' });
    const version = this.env.VERSION?.id;
    let denied = await this.get('denied');
    if (denied && denied.version !== version) denied = null; // identifiants changés
    // Après trois refus, on n'insiste que deux fois par jour, pour ne pas faire bloquer le compte.
    if (denied?.count >= 3 && at - denied.at < 12 * HOUR) return this.deliver([]);

    const memory = await this.get('memory', {});
    let messages = [];
    try {
      const all = await this.read();
      messages = [...blind(memory, false, at), ...judge(all, memory, at)];
      await this.ctx.storage.delete('denied');
      await this.put('devices', all.map((d) => d.deviceId));
      await this.put('last', { at, state: 'ok', rooms: Object.keys(memory.rooms).length });
    } catch (error) {
      console.error(error.message);
      if (error instanceof Denied) {
        const count = (denied?.count || 0) + 1;
        await this.put('denied', { version, count, at });
        if (count === 3) messages = [{ tag: 'denied', title: 'Clim : surveillance arrêtée', body: 'Atlantic refuse tes identifiants. Si tu as changé de mot de passe, mets-le à jour dans Cloudflare.' }];
      } else messages = blind(memory, true, at);
      await this.put('last', { at, state: error instanceof Denied ? 'denied' : 'error', detail: error.message });
    }
    await this.put('memory', memory);
    await this.deliver(messages);
  }

  /** Un message non parti est retenté à la lecture suivante, pendant deux heures. */
  async deliver(messages, only) {
    const at = Date.now();
    const phones = await this.get('phones', []);
    const waiting = [...await this.get('waiting', []), ...messages.flatMap((message) => phones.filter((p) => !only || p.endpoint === only)
      .map((p) => ({ message, to: p.endpoint, at })))];
    if (!waiting.length) return;
    const keys = await this.keys();
    const failed = [];
    const gone = new Set();
    for (const item of waiting) {
      const phone = phones.find((p) => p.endpoint === item.to);
      if (!phone || gone.has(item.to)) continue;
      const status = await push(keys, this.env.APP, phone, item.message).catch(() => 0);
      if (status === 404 || status === 410) gone.add(item.to);
      else if (status < 200 || status > 299) {
        console.error('notification refusée', status);
        if (at - item.at < 2 * HOUR) failed.push(item);
      }
    }
    await this.put('waiting', failed);
    if (gone.size) await this.put('phones', (await this.get('phones', [])).filter((p) => !gone.has(p.endpoint)));
  }

  /** L'app prouve qu'elle est connectée au même compte Cozytouch : sa session doit voir les mêmes appareils. */
  async subscribe(body) {
    const known = await this.get('devices', []);
    if (!known.length) return 503;
    if (typeof body?.token !== 'string' || !valid(body.phone)) return 400;
    try {
      const seen = new Set((await devices(body.token)).map((d) => d.deviceId));
      if (!known.every((id) => seen.has(id))) return 403;
    } catch (error) { return error instanceof Denied ? 403 : 502; }
    const { endpoint, keys: { p256dh, auth } } = body.phone;
    const phones = (await this.get('phones', [])).filter((p) => p.endpoint !== endpoint && p.endpoint !== body.replaces);
    await this.put('phones', [...phones, { endpoint, keys: { p256dh, auth } }].slice(-PHONES));
    if (body.welcome) await this.deliver([{ tag: 'welcome', title: 'Notifications activées', body: 'Je te préviendrai ici si la clim ne se rallume pas ou si le hub se déconnecte.' }], endpoint);
    return 200;
  }

  async unsubscribe(body) {
    const phones = await this.get('phones', []);
    await this.put('phones', phones.filter((p) => p.endpoint !== body?.endpoint));
    return 200;
  }

  /** Page publique : dit si le service marche, sans rien révéler de la maison. */
  async status() {
    const last = await this.get('last');
    if (!last) return 'Service installé. Première vérification dans cinq minutes au plus : recharge la page.';
    const time = new Date(last.at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
    const text = {
      ok: last.rooms ? 'Tout va bien : la clim est surveillée.' : 'Connexion réussie, mais aucune clim trouvée sur ce compte.',
      missing: 'Il manque COZYTOUCH_EMAIL ou COZYTOUCH_PASSWORD dans les réglages Cloudflare.',
      denied: 'Atlantic refuse les identifiants. Vérifie COZYTOUCH_EMAIL et COZYTOUCH_PASSWORD dans Cloudflare.',
      error: `Atlantic ne répond pas au service : ${last.detail}.`,
    }[last.state];
    return `${text}\nDernière vérification : ${time}`;
  }
}
