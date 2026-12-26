// Décide quand prévenir. Aucun réseau ici : des appareils, une heure et une mémoire en entrée, des messages en sortie.
import { CAP, agenda, away, isOff, read, rooms, week } from '../model.js';

const MINUTE = 60000;
const LATE = 15; // minutes laissées à la clim pour repartir
const OFFLINE = 15; // minutes de coupure avant de prévenir
const BLIND = 60; // minutes sans réponse d'Atlantic avant de prévenir

/** La même heure, lue à Paris : le planning est en heure locale, les serveurs sont en temps universel. */
export function paris(at) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(at);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return new Date(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
}

const clock = (minute) => `${Math.floor(minute / 60)}h${String(minute % 60).padStart(2, '0')}`;
const degrees = (n) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}°`;

/** Une coupure : un message quand elle dure, un autre quand elle finit. */
function outage(memory, key, broken, at, delay, begin, end) {
  if (!broken) {
    const told = memory[key]?.told;
    delete memory[key];
    return told ? [end] : [];
  }
  memory[key] ??= { since: at };
  if (memory[key].told || at - memory[key].since < delay * MINUTE) return [];
  memory[key].told = true;
  return [begin];
}

/** Atlantic ne répond plus, ou répond de nouveau. */
export const blind = (memory, broken, at) => outage(memory, 'blind', broken, at, BLIND,
  { tag: 'blind', title: 'Clim : surveillance interrompue', body: 'Le service Atlantic ne répond plus depuis une heure. Je continue d\'essayer.' },
  { tag: 'blind', title: 'Clim : surveillance rétablie', body: 'Le service Atlantic répond de nouveau.' });

export function judge(devices, memory, at) {
  const messages = [];
  const now = paris(at);
  const found = rooms(devices);
  const device = (id) => devices.find((d) => d.deviceId === id);
  const lost = (d) => d?.isAvailable === false;
  const hubLost = found.some((room) => lost(device(device(room.id).masterDeviceId)));
  messages.push(...outage(memory, 'hub', hubLost, at, OFFLINE,
    { tag: 'hub', title: 'Hub Cozytouch déconnecté', body: 'Vérifie sa prise et ta box. En attendant, la clim ne reçoit plus les commandes de l\'app.' },
    { tag: 'hub', title: 'Hub Cozytouch reconnecté', body: 'Tu peux de nouveau piloter la clim.' }));

  memory.rooms ??= {};
  for (const room of found) {
    const mine = memory.rooms[room.id] ??= {};
    const r = read(room);
    const roomLost = lost(device(room.id));
    if (!hubLost) {
      messages.push(...outage(mine, 'offline', roomLost, at, OFFLINE,
        { tag: `offline-${room.id}`, title: `${r.name} : clim injoignable`, body: 'Le hub répond, mais plus la clim. Vérifie qu\'elle est sous tension.' },
        { tag: `offline-${room.id}`, title: `${r.name} : clim de nouveau joignable`, body: 'Tout est rentré dans l\'ordre.' }));
    }
    if (hubLost || roomLost) continue; // l'état affiché par Atlantic est périmé

    // Une clim éteinte n'annonce plus son mode : on garde le dernier connu pour lire le bon planning.
    if (r.on) mine.kind = r.cooling ? 'cool' : 'heat';
    const plan = week(room, mine.kind || 'heat');
    const slot = plan && agenda(plan, now).now;
    if (!slot) continue;
    const late = (now.getHours() * 60 + now.getMinutes() - slot.minute + 1440) % 1440;
    const start = Math.floor(at / MINUTE) - late;
    const turning = r.on && Number(room.values.get(CAP.running) ?? 1) !== 0;
    if (mine.start === undefined) mine.seen = true; // première lecture : on ne sait pas ce qui s'est passé avant
    else if (mine.start !== start) mine.seen = false;
    mine.start = start;
    // Vue en marche dans cette plage, puis éteinte : c'est quelqu'un qui l'a voulu.
    if (turning) mine.seen = true;
    if (away(room, new Date(at))?.started) mine.seen = true; // absence : éteinte exprès
    if (r.program && !r.override && !isOff(slot) && !mine.seen && late >= LATE) {
      mine.seen = true;
      messages.push({
        tag: `start-${room.id}`,
        title: `${r.name} : la clim ne s'est pas rallumée`,
        body: `Le programme prévoyait ${degrees(slot.temp)} à ${clock(slot.minute)}. Ouvre l'app pour l'allumer.`,
      });
    }
  }
  return messages;
}
