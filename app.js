import * as cloud from './api.js';
import * as demo from './demo.js';
import * as notify from './notify.js';
import { CAP, MODES, activity, away, boost, isOff, limits, orders, problem, read, rooms, week } from './model.js';

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem('clim.' + k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('clim.' + k, v); } catch { /* tant pis */ } },
};

let source = cloud;
let list = [];
let current = Number(store.get('room')) || null;
let pending = 0; // commandes en cours : la relecture ne doit pas les écraser
let queue = Promise.resolve();
let generation = 0;
let message = '';
let misses = 0; // lectures ratées d'affilée
const held = new Map(); // valeurs envoyées, le temps qu'Atlantic les renvoie à jour
const HOLD = 60000;
const SETTLE = 20000; // la clim met quelques secondes à démarrer ou à s'arrêter
let editing = null; // journée du planning en cours de modification

const room = () => list.find((r) => r.id === current) || list[0];
const degrees = (n) => (n == null ? '–' : n.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + '°');

// Les panneaux : planning, absence, plus.
const sheets = [...document.querySelectorAll('dialog')];
const closeSheets = () => sheets.forEach((sheet) => sheet.close());
for (const sheet of sheets) {
  $('open-' + sheet.id).onclick = () => { $('away-error').textContent = ''; sheet.showModal(); sheet.scrollTop = 0; };
  sheet.onclick = (event) => { if (event.target === sheet) sheet.close(); }; // toucher à côté
  sheet.querySelector('.close').onclick = () => sheet.close();
}

function show(id) {
  for (const main of document.querySelectorAll('main')) main.hidden = main.id !== id;
  if (id !== 'room') closeSheets();
}
function paint(ground, shade) {
  document.documentElement.style.setProperty('--ground', ground);
  document.documentElement.style.setProperty('--shade', shade);
  document.querySelector('meta[name=theme-color]').content = ground;
}
function wait(text, failed = false) {
  $('wait-text').textContent = text;
  $('retry').hidden = $('leave').hidden = !failed;
  show('wait');
}
function askLogin(text = '') {
  list = [];
  editing = null;
  paint('#C9D0D3', '#AEB8BC');
  $('login-error').textContent = text;
  show('login');
}

/** Garde les boutons existants quand rien n'a changé dans la liste, pour ne pas perdre le focus. */
function buttons(parent, items) {
  const key = items.map((i) => i.key).join();
  if (parent.dataset.key !== key) {
    parent.dataset.key = key;
    parent.replaceChildren(...items.map((item) => {
      const b = document.createElement('button');
      if (item.icon) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', 26); svg.setAttribute('height', 26);
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', item.icon);
        svg.append(path); b.append(svg);
      }
      b.append(document.createElement('span'));
      return b;
    }));
  }
  items.forEach((item, i) => {
    const b = parent.children[i];
    b.querySelector('span').textContent = item.label;
    b.setAttribute('aria-pressed', String(item.on));
    b.disabled = Boolean(item.disabled);
    b.onclick = item.act;
  });
}

const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
let day = null; // jour choisi à la main dans le planning ; sinon aujourd'hui
let kind = null; // planning choisi à la main ; sinon celui du mode en cours

function drawWeek(me, r) {
  const weeks = { heat: week(me, 'heat'), cool: week(me, 'cool') };
  const wanted = kind ?? (r.cooling ? 'cool' : 'heat');
  const shown = weeks[wanted] ? wanted : weeks.heat ? 'heat' : 'cool';
  $('open-week').hidden = !weeks[shown];
  if (!weeks[shown]) return;
  buttons($('kinds'), weeks.heat && weeks.cool ? [['heat', 'Chauffage'], ['cool', 'Froid']].map(([key, label]) => ({
    key, label, on: key === shown, act: () => { kind = key; draw(); },
  })) : []);
  const source = weeks[shown];
  // Les jours identiques ensemble ; d'abord ceux d'aujourd'hui.
  const all = groups(source.days);
  const today = (new Date().getDay() + 6) % 7;
  const days = all.find((g) => g.includes(day ?? today));
  buttons($('groups'), all.length < 2 ? [] : all.map((g) => ({
    key: g.join(''), label: daysName(g), on: g === days, act: () => { day = g[0]; draw(); },
  })));
  $('days').replaceChildren(...dayView(me, shown, source, days, days.includes(today)));
}

/** Les jours au planning identique, ensemble : [[0, 1, 2, 3, 4], [5, 6]]. */
function groups(days) {
  const found = new Map();
  days.forEach((slots, day) => {
    const key = JSON.stringify(slots);
    found.set(key, [...(found.get(key) || []), day]);
  });
  return [...found.values()];
}

function daysName(days) {
  const names = days.map((d) => DAYS[d].toLowerCase());
  const last = days.length - 1;
  let text = names.join(', ');
  if (days.length === 7) text = 'tous les jours';
  else if (days.length === 2) text = names.join(' et ');
  else if (last > 1 && days[last] - days[0] === last) text = `${names[0]} à ${names[last]}`;
  return text[0].toUpperCase() + text.slice(1);
}

// Du bleu à l'orange, sur les températures qu'on règle vraiment dans ce mode.
const TINTS = [[155, 208, 242], [255, 226, 190], [255, 129, 87]];
function tint(slot, which) {
  if (!slot || isOff(slot)) return '#E6ECEE';
  const [low, high] = which === 'cool' ? [19, 28] : [16, 24];
  const at = Math.min(1, Math.max(0, (slot.temp - low) / (high - low))) * 2;
  const from = TINTS[Math.min(1, Math.floor(at))];
  const to = TINTS[Math.min(1, Math.floor(at)) + 1];
  const part = at - Math.min(1, Math.floor(at));
  return `rgb(${from.map((c, i) => Math.round(c + (to[i] - c) * part)).join()})`;
}

const make = (tag, name = '', text = '') => {
  const element = document.createElement(tag);
  element.className = name;
  element.textContent = text;
  return element;
};
const slotText = (slot) => (isOff(slot) ? 'arrêt' : degrees(slot.temp));

const draws = (tag, attributes, text) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text) element.textContent = text;
  return element;
};
const until = (minute) => (minute === 1440 ? 'minuit' : clock(minute, 'h'));

/** La journée en morceaux { from, to, temp, state }, du premier au dernier instant. */
function pieces(source, day) {
  const slots = source.days[day];
  // Avant le premier horaire, c'est la dernière température de la veille qui tient.
  let carried = null;
  for (let back = 1; back <= 7 && !carried; back++) carried = source.days[(day - back + 7) % 7].at(-1) || null;
  if (!carried) return [];
  const starts = slots[0]?.minute === 0 ? slots : [{ ...carried, minute: 0 }, ...slots];
  const found = [];
  starts.forEach((slot, i) => {
    const to = starts[i + 1]?.minute ?? 1440;
    const last = found.at(-1);
    if (last && slotText(last) === slotText(slot)) last.to = to;
    else found.push({ from: slot.minute, to, temp: slot.temp, state: slot.state });
  });
  return found;
}

const SUN = 'M14 28a8 8 0 0 1 16 0M10 28h24M22 13v3M11.5 18.5l2 2M32.5 18.5l-2 2';
const MOON = 'M29 25.5A9 9 0 0 1 18.5 15a9 9 0 1 0 10.5 10.5z';
const RING = 122;

/** Une horloge de 24 heures, minuit en haut. Au centre : maintenant, ou la durée totale pour un autre jour. */
function dial(parts, which, now) {
  const at = (minute, radius) => {
    const angle = (minute / 720) * Math.PI - Math.PI / 2;
    return [150 + radius * Math.cos(angle), 150 + radius * Math.sin(angle)].map((n) => n.toFixed(2));
  };
  const svg = draws('svg', { viewBox: '10 10 280 280', class: 'dial', 'aria-hidden': 'true' });
  svg.append(draws('circle', { cx: 150, cy: 150, r: RING, class: 'ring', stroke: tint(null, which) }));
  const active = parts.filter((p) => !isOff(p));
  for (const p of active) {
    const whole = p.to - p.from === 1440;
    const [x1, y1] = at(p.from + 3, RING);
    const [x2, y2] = at(p.to - 3, RING);
    svg.append(whole ? draws('circle', { cx: 150, cy: 150, r: RING, class: 'ring', stroke: tint(p, which) })
      : draws('path', { d: `M${x1} ${y1}A${RING} ${RING} 0 ${p.to - p.from > 720 ? 1 : 0} 1 ${x2} ${y2}`, class: 'ring', stroke: tint(p, which) }));
  }
  for (let hour = 0; hour < 24; hour++) {
    const [x, y] = at(hour * 60, hour % 6 ? 97 : 91);
    svg.append(hour % 6 ? draws('circle', { cx: x, cy: y, r: 1.5, class: 'tick' }) : draws('text', { x, y: Number(y) + 5, class: 'hour' }, `${hour}h`));
  }
  let [big, small] = ['', ''];
  if (now === null) {
    const total = active.reduce((sum, p) => sum + p.to - p.from, 0);
    [big, small] = [clock(total, 'h'), which === 'cool' ? 'de froid par jour' : 'de chauffage par jour'];
  } else {
    const [x, y] = at(now, RING);
    svg.append(draws('circle', { cx: x, cy: y, r: 11, fill: '#fff' }), draws('circle', { cx: x, cy: y, r: 7, fill: '#14232B' }));
    const current = parts.findLast((p) => p.from <= now);
    const next = parts[parts.indexOf(current) + 1];
    big = isOff(current) ? 'Arrêt' : degrees(current.temp);
    small = isOff(current) && next ? `puis ${slotText(next)} à ${clock(next.from, 'h')}` : `jusqu'à ${until(current.to)}`;
  }
  svg.append(draws('text', { x: 150, y: big.length > 4 ? 160 : 166, class: big.length > 4 ? 'big long' : 'big' }, big), draws('text', { x: 150, y: 190, class: 'small-text' }, small));
  return svg;
}

/** Le cadran du jour, ses plages en clair, et de quoi les modifier. */
function dayView(me, which, source, days, isToday) {
  const parts = pieces(source, days[0]);
  const change = make('button', 'dark', 'Modifier');
  change.setAttribute('aria-label', `Modifier ${daysName(days).toLowerCase()}`);
  change.onclick = () => edit(me, which, days);
  if (!parts.length) return [make('p', '', 'Rien de prévu.'), change];
  const date = new Date();
  const list = make('ul', 'ranges');
  list.append(...parts.filter((p) => !isOff(p)).map((p) => {
    const middle = (p.from + p.to) / 2;
    const name = p.to - p.from > 600 ? 'Journée' : middle < 300 ? 'Nuit' : middle < 720 ? 'Matin' : middle <= 1020 ? 'Après-midi' : middle < 1320 ? 'Soir' : 'Nuit';
    const row = make('li');
    const icon = draws('svg', { viewBox: '0 0 44 44', width: 44, height: 44, 'aria-hidden': 'true' });
    icon.style.background = tint(p, which);
    icon.append(draws('path', { d: name === 'Soir' || name === 'Nuit' ? MOON : SUN }));
    const text = make('div');
    text.append(make('b', '', name), ' ', make('span', '', `${clock(p.from, 'h')} à ${until(p.to)}`));
    row.append(icon, text, ' ', make('strong', '', degrees(p.temp)));
    return row;
  }));
  const rest = parts.some(isOff) ? [make('p', 'rest', list.children.length ? 'Arrêt le reste du temps.' : 'Arrêt toute la journée.')] : [];
  return [dial(parts, which, isToday ? date.getHours() * 60 + date.getMinutes() : null), list, ...rest, change];
}

const clock = (minute, between) => {
  const hours = String(Math.floor(minute / 60));
  return (between === ':' ? hours.padStart(2, '0') : hours) + between + String(minute % 60).padStart(2, '0');
};

function edit(me, which, days) {
  flush();
  const source = week(me, which);
  editing = {
    me, which, name: daysName(days), week: source, limits: limits(me, which), chosen: new Set(days),
    before: source.days[days[0]], slots: source.days[days[0]].map((s) => ({ ...s })),
  };
  $('edit-error').textContent = '';
  drawEdit();
  show('edit');
  scrollTo(0, 0);
}

function drawEdit() {
  const { which, name: title, slots, chosen, limits: limit } = editing;
  $('edit-title').textContent = `${title}, ${which === 'cool' ? 'froid' : 'chauffage'}`;
  $('slots').replaceChildren(...slots.map((slot, i) => {
    const row = document.createElement('div');
    row.className = 'slot';
    const time = document.createElement('input');
    time.type = 'time';
    time.step = limit.every * 60;
    time.value = clock(slot.minute, ':');
    time.setAttribute('aria-label', `Horaire ${i + 1}`);
    time.onchange = () => {
      const [h, m] = time.value.split(':').map(Number);
      if (Number.isFinite(h) && Number.isFinite(m)) {
        // iOS laisse choisir toutes les minutes : on revient sur la grille de la clim.
        slot.minute = Math.min(1440 - limit.every, Math.round((h * 60 + m) / limit.every) * limit.every);
      }
      time.value = clock(slot.minute, ':');
    };
    const value = document.createElement('output');
    const button = (text, label, act) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.setAttribute('aria-label', `${label}, horaire ${i + 1}`);
      b.onclick = act;
      return b;
    };
    const move = (by) => {
      if (isOff(slot)) Object.assign(slot, { state: 0, temp: limit.min });
      else slot.temp = Math.min(limit.max, Math.max(limit.min, slot.temp + by * limit.step));
      update();
    };
    const less = button('−', 'Moins chaud', () => move(-1));
    const more = button('+', 'Plus chaud', () => move(1));
    const remove = button('✕', 'Retirer', () => { slots.splice(i, 1); drawEdit(); });
    remove.className = 'remove';
    const update = () => {
      value.textContent = isOff(slot) ? 'Arrêt' : degrees(slot.temp);
      less.disabled = isOff(slot) || slot.temp <= limit.min;
      more.disabled = !isOff(slot) && slot.temp >= limit.max;
    };
    update();
    row.append(time, less, value, more, remove);
    return row;
  }));
  $('add').disabled = slots.length >= limit.slots;
  buttons($('copies'), DAYS.map((name, d) => ({
    key: d, label: name.slice(0, 3), on: chosen.has(d),
    act: () => { if (!chosen.delete(d)) chosen.add(d); drawEdit(); },
  })));
}

$('add').onclick = () => {
  const { slots, limits: limit, me, which } = editing;
  slots.sort((a, b) => a.minute - b.minute);
  const last = slots.at(-1);
  const minute = last ? Math.min(last.minute + Math.max(60, limit.gap), 1440 - limit.every) : 420;
  const temp = last && !isOff(last) ? last.temp : Number(me.values.get(which === 'cool' ? CAP.cool : CAP.heat)) || limit.min;
  slots.push({ minute, temp, state: 0 });
  drawEdit();
};
$('cancel').onclick = () => { editing = null; draw(); $('week').showModal(); };
$('save').onclick = () => {
  const { me, week: source, chosen, slots, before, limits: limit } = editing;
  const wrong = chosen.size ? problem(slots, before, limit) : 'Choisis au moins un jour.';
  $('edit-error').textContent = wrong || '';
  if (wrong) return;
  editing = null;
  command(me, orders.week(source, [...chosen].sort(), slots), async (from, target, steps) => {
    message = 'Enregistrement du planning…';
    draw();
    for (const [id, value] of steps) await from.write(target.id, id, value);
    message = 'Planning enregistré.';
    draw();
  });
};

function statusText(r, live) {
  if (live.away?.started) return 'Absence, clim éteinte';
  if (!r.on) return r.program ? 'Éteinte, programme activé' : 'Éteinte';
  const mode = r.mode.label.toLowerCase();
  if (live.pausedByPlan && live.paused) return 'Arrêtée par le programme';
  if (live.paused) return 'Programme activé, mais la clim ne tourne pas';
  if (live.waiting) return `Mode ${mode} demandé, la clim ne tourne pas encore`;
  if (r.program && r.override) return `En marche, mode ${mode}`;
  return `En marche, mode ${mode}${r.program === null ? '' : r.program ? ', programme' : ', manuel'}`;
}

const inMinutes = (minutes) => {
  const end = new Date(Date.now() + minutes * 60000);
  return clock(end.getHours() * 60 + end.getMinutes(), 'h');
};

const moment = (ms) => {
  const d = new Date(ms);
  return `${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${clock(d.getHours() * 60 + d.getMinutes(), 'h')}`;
};
function agendaText(r, { follows, away: gone }) {
  if (gone?.started) return gone.until ? `Reprise du programme ${moment(gone.until)}` : 'Éteinte jusqu\'à ton retour';
  if (r.on && r.program && r.override) {
    return r.left > 0 ? `${degrees(r.target)} jusqu'à ${inMinutes(r.left)} environ, puis retour au programme`
      : `${degrees(r.target)} pour un temps, puis retour au programme`;
  }
  if (!r.on || !follows?.now) return '';
  const now = `${r.program ? 'Programme' : 'Au programme'} : ${slotText(follows.now)}`;
  if (!follows.next) return now;
  const day = follows.days === 0 ? '' : follows.days === 1 ? 'demain ' : `${DAYS[((new Date().getDay() + 6) % 7 + follows.days) % 7].toLowerCase()} `;
  return `${now} jusqu'à ${day}${clock(follows.next.minute, 'h')}, puis ${slotText(follows.next)}`;
}

/** Les réglages bruts de la pièce, sans nom ni identifiant, pour comprendre un problème. */
const STATE = [7, 181, 184, 153, 40, 177, 117, 157, 158, 159, 166, 172, 100261, 100505, 100506, 100507, 104044, 104050, 104051, 303, 100300];
const compact = (value) => String(value ?? '-').replace(/,?\[0(,0)+\]/g, '').replace(/\s/g, '');
const snapshot = (v) => STATE.map((id) => `${id}=${compact(v.get(id))}`).join(' ');
/** Les dernières commandes de cette app, gardées sur le téléphone : pour savoir si un réglage vient d'elle ou d'ailleurs. */
const HISTORY = 10;
const history = () => { try { return JSON.parse(store.get('history')) || []; } catch { return []; } };
function remember(target, steps, before) {
  const sent = steps.map(([id, value]) => `${id}=${compact(value)}`).join(' ');
  const line = `${new Date().toLocaleString('fr-FR')} · pièce ${list.findIndex((x) => x.id === target.id) + 1} · ${sent}`;
  if (source !== demo) store.set('history', JSON.stringify([...history(), line].slice(-HISTORY)));
  lastCommand = `Avant la dernière commande : ${snapshot(before)}`;
}
/** Une durée écoulée depuis la dernière lecture : la clim suit de nouveau le programme. */
function expire(me) {
  const { override, left } = read(me);
  if (override && left > 0 && Date.now() > me.at + left * 60000) me.values.set(CAP.override, '0');
}
let lastCommand = '';
async function copyState() {
  const values = room().raw || room().values;
  const plan = Array.from({ length: 7 }, (_, day) => compact(values.get(100320 + day))).join(' ');
  const text = [new Date().toLocaleString('fr-FR'), "Commandes de l'app :", ...history(), lastCommand, `Maintenant : ${snapshot(values)}`, `Hub : ${[CAP.hubAway, CAP.hubWindow].map((id) => `${id}=${(room().hub?.raw || room().hub?.values)?.get(id) ?? '-'}`).join(' ')} · pièce 100260=${values.get(100260) ?? '-'}`, `Planning : ${plan}`].filter(Boolean).join('\n');
  try { await navigator.clipboard.writeText(text); message = 'État copié. Colle-le dans la discussion.'; } catch { message = text; }
  draw();
}
$('state').onclick = () => { closeSheets(); copyState(); };

let switching = false; // activation des notifications en cours
async function toggleNotify() {
  switching = true;
  message = '';
  try {
    const turn = notify.active() ? notify.disable() : notify.enable();
    draw();
    await turn;
    message = notify.active() ? 'Notifications activées.' : 'Notifications désactivées.';
  } catch (error) {
    if (error instanceof cloud.LoginNeeded) return failed(error);
    message = error.message;
  } finally {
    switching = false;
  }
  draw();
}
$('notify').onclick = () => { closeSheets(); toggleNotify(); };

function draw() {
  const me = room();
  if (!me) return;
  expire(me);
  const r = read(me);
  const live = { ...activity(me, new Date()), away: away(me, new Date()) };
  const gone = Boolean(live.away?.started);
  const turning = r.on && !gone && !live.paused && !live.waiting;
  paint(turning ? r.mode.ground : '#C9D0D3', turning ? r.mode.shade : '#AEB8BC');
  buttons($('tabs'), list.length < 2 ? [] : list.map((x) => ({
    key: x.id, label: read(x).name, on: x === me,
    act: () => { flush(); current = x.id; kind = null; store.set('room', x.id); message = ''; draw(); },
  })));
  $('name').textContent = r.name;
  $('status').textContent = statusText(r, live);
  $('agenda').textContent = agendaText(r, live);
  $('power').setAttribute('aria-pressed', String(r.on && !live.paused && !gone));
  $('power').disabled = gone;
  $('halt').hidden = !live.paused || gone;
  $('halt').onclick = () => { closeSheets(); command(me, orders.off(me, new Date()), switchOff); };
  $('air').style.opacity = turning ? '' : 0;
  $('air').style.strokeWidth = { 1: 5, 2: 8, 3: 13, quiet: 3 }[r.fan] ?? 7;

  const fixed = !r.on || gone || live.paused || r.mode.id === 'fan' || r.target == null;
  $('target').textContent = r.mode?.id === 'fan' ? '–' : degrees(r.target);
  $('target').style.opacity = fixed ? 0.5 : 1;
  $('down').disabled = fixed || r.target <= r.min;
  $('up').disabled = fixed || r.target >= r.max;
  $('ambient').textContent = r.ambient == null ? '' : `${degrees(r.ambient)} dans la pièce`;

  buttons($('modes'), r.modes.map((m) => ({
    key: m.id, label: m.label, icon: m.icon, on: m === r.mode, disabled: gone, act: () => setMode(m),
  })));
  $('fan-block').hidden = !r.fans.length;
  buttons($('fans'), r.fans.map(([value, label]) => ({
    key: value, label, on: value === r.fan, disabled: !r.on || gone, act: () => command(me, orders.fan(me, value)),
  })));
  const option = (label, id, on) => ({
    key: id, label, on, disabled: !r.on || gone, act: () => command(me, orders.toggle(id, !on)),
  });
  buttons($('options'), [
    r.swing !== null && option('Oscillation', CAP.swing, r.swing),
    r.powerful !== null && option('Puissance', CAP.powerful, r.powerful),
    r.program !== null && { ...option('Programme', CAP.program, r.program), act: () => command(me, orders.program(me, !r.program)) },
  ].filter(Boolean));
  $('resume').hidden = gone || !(r.on && r.program && r.override);
  $('resume').onclick = () => command(me, orders.resume(me));
  $('back').hidden = !live.away;
  $('back').textContent = gone ? 'De retour : reprendre le programme' : `Annuler l'absence prévue ${live.away ? moment(live.away.from) : ''}`;
  $('open-away').hidden = !me.hub || Boolean(live.away);
  $('away-rooms').hidden = list.length < 2;
  const offer = !gone && boost(me, new Date(), preferred(me, r));
  $('boost').hidden = !offer;
  if (offer) {
    $('boost-title').textContent = `${offer.mode.id === 'cool' ? 'Rafraîchir' : 'Chauffer'} maintenant à ${degrees(offer.temp)}, puis programme`;
    buttons($('boosts'), offer.hours.map((hours) => ({
      key: hours, on: false, label: hours === offer.until ? `Jusqu'à ${inMinutes(hours * 60)}` : `${hours} h`,
      act: () => startBoost(me, offer, hours),
    })));
  }
  drawWeek(me, r);
  $('notify').hidden = source === demo || !notify.offered();
  $('notify').disabled = switching;
  $('notify').textContent = `${notify.active() ? 'Désactiver' : 'Activer'} les notifications`;
  $('message').textContent = message;
  $('logout').textContent = source === demo ? 'Quitter la démo' : 'Se déconnecter';
  if (!editing) show('room');
}

function failed(error) {
  if (error instanceof cloud.LoginNeeded) return askLogin(error.message);
  message = error.message;
  if (list.length) draw(); else wait(message, true);
}

const same = (a, b) => String(a ?? '') === String(b) || (String(b) !== '' && Number(a) === Number(b))
  || String(a).replace(/\s/g, '') === String(b);

/** Atlantic renvoie parfois l'ancienne valeur juste après une commande : on garde la nouvelle en attendant. */
function hold(id, steps) {
  const mine = held.get(id) || new Map();
  for (const [cap, value] of steps) mine.set(cap, { value, at: Date.now() });
  held.set(id, mine);
}
function settle(fresh) {
  for (const r of [...fresh, ...new Set(fresh.map((x) => x.hub).filter(Boolean))]) {
    r.raw = new Map(r.values);
    r.at = Date.now();
    const mine = held.get(r.id);
    if (!mine) continue;
    const starting = mine.get(CAP.service) || mine.get(CAP.program);
    for (const [cap, { value, at }] of mine) {
      if (Date.now() - at > HOLD) mine.delete(cap);
      else if (!same(r.values.get(cap), value)) r.values.set(cap, value);
    }
    if (starting && Date.now() - starting.at < SETTLE && r.values.has(CAP.running)) r.values.set(CAP.running, r.values.get(CAP.service));
  }
  return fresh;
}

async function refresh() {
  const started = generation;
  const from = source;
  try {
    const fresh = settle(rooms(await from.devices()));
    misses = 0;
    if (from !== source || (list.length && (pending || drag || editing || started !== generation))) return; // une commande est partie entre-temps
    if (!fresh.length) {
      return wait("Aucune clim trouvée sur ce compte. Si ton boîtier est l'ancien « Bridge Cozytouch », cette app ne le gère pas encore.", true);
    }
    list = fresh;
    draw();
  } catch (error) {
    if (from !== source) return;
    // Une relecture ratée ne change rien à la clim : on ne le dit que si ça dure.
    if (error instanceof cloud.Unreachable && list.length && ++misses < 3) return;
    failed(error);
  }
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Éteint, puis relit la clim : si elle est restée en manuel, redemande le programme une fois. */
async function switchOff(from, target, steps) {
  for (const [id, value] of steps) {
    // Rien ne doit empêcher l'arrêt, même un programme refusé.
    try { await from.write(target.id, id, value); } catch (error) {
      if (id === CAP.service || error instanceof cloud.LoginNeeded) throw error;
    }
  }
  if (!steps.some(([id]) => id === CAP.program)) return;
  for (let attempt = 0; ; attempt++) {
    await pause(attempt ? 8000 : 4000);
    const now = rooms(await from.devices()).find((r) => r.id === target.id);
    if (!now || read(now).program !== false) return;
    if (attempt) break;
    await from.write(target.id, CAP.program, '1').catch(() => {});
  }
  if (!steps.some(([id]) => id === CAP.service)) {
    // On comptait sur le programme pour l'arrêter : on l'éteint directement.
    await from.write(target.id, CAP.service, '0');
    hold(target.id, [[CAP.service, '0']]);
    target.values.set(CAP.service, '0');
  }
  held.get(target.id)?.delete(CAP.program);
  target.values.set(CAP.program, '0');
  message = 'Éteinte, mais restée en manuel : la clim a refusé le programme.';
}

/** Lance la clim pour quelques heures, puis vérifie qu'elle a bien retenu le retour au programme. */
function startBoost(me, offer, hours) {
  flush();
  const steps = orders.boost(me, offer, hours);
  command(me, steps, async (from, target) => {
    try {
      for (const [id, value] of steps) await from.write(target.id, id, value);
    } catch (error) {
      if (!(error instanceof cloud.Unreachable)) throw error;
      await confirm(from, target, steps);
    }
    const check = async () => {
      await pause(8000);
      const now = rooms(await from.devices()).find((r) => r.id === target.id);
      return now ? read(now) : { override: true, left: 1 };
    };
    let now = await check();
    if (now.override && now.left > 0) return;
    // La durée n'a pas pris : on la redemande, cette fois avec le programme déjà actif.
    for (const [id, value] of steps.filter(([id]) => id !== CAP.program && id !== CAP.service)) await from.write(target.id, id, value);
    now = await check();
    if (now.override) return;
    // Sans durée retenue, le programme l'arrêterait : elle continue en manuel, et on le dit.
    const manual = [[CAP.program, '0'], ...steps.filter(([id]) => id === CAP.heat || id === CAP.cool)];
    for (const [id, value] of manual) await from.write(target.id, id, value);
    held.delete(target.id);
    hold(target.id, manual);
    for (const [id, value] of [...manual, [CAP.override, '0']]) target.values.set(id, value);
    message = "Ta clim n'a pas gardé la durée. Elle tourne en manuel : pense à remettre « Programme ».";
    if (from === source) draw();
  });
  const left = [[CAP.overrideLeft, String(hours * 60)]];
  me.values.set(...left[0]);
  me.at = Date.now();
  hold(me.id, left);
  draw();
}

/** Enregistre l'absence dans le hub (ou l'enlève), puis vérifie qu'il l'a bien prise. */
function setAway(me, steps, wanted, failure) {
  const { hub } = me;
  const before = new Map(hub.values);
  const others = wanted ? list.filter((x) => x !== me && x.hub === hub).map((x) => [x, orders.leave(x)]) : [];
  for (const [id, value] of steps) hub.values.set(id, value);
  hold(hub.id, steps);
  command(me, wanted ? orders.leave(me) : [], async (from, target, own) => {
    const taken = async () => {
      for (const delay of [4000, 8000]) {
        await pause(delay);
        const now = rooms(await from.devices()).find((x) => x.id === target.id);
        if (now && Boolean(away(now, new Date())) === wanted) return true;
      }
      return false;
    };
    try {
      for (const [id, value] of own) await from.write(target.id, id, value);
      for (const [other, list] of others) for (const [id, value] of list) await from.write(other.id, id, value);
      for (let attempt = 0; attempt < 2; attempt++) {
        for (const [id, value] of steps) {
          // Certains hubs refusent l'une des deux écritures et prennent quand même l'absence : seule la relecture compte.
          try { await from.write(hub.id, id, value); } catch (error) { if (error instanceof cloud.LoginNeeded) throw error; }
        }
        if (await taken()) return;
      }
      throw new Error(failure);
    } catch (error) {
      held.delete(hub.id);
      const shown = list.find((x) => x.id === target.id)?.hub || hub;
      for (const [id] of steps) shown.values.set(id, before.get(id));
      throw error instanceof cloud.Unreachable ? new Error(`${error.message} ${failure}`) : error;
    }
  }, steps);
}
$('leave-now').onclick = () => {
  flush();
  const back = $('back-at').value ? Math.floor(new Date($('back-at').value).getTime() / 1000) : null;
  const now = Math.floor(Date.now() / 1000);
  if (back !== null && !(back > now)) { $('away-error').textContent = 'Choisis un retour dans le futur, ou laisse la date vide.'; return; }
  closeSheets();
  setAway(room(), orders.away(now, back), true, "Le hub n'a pas enregistré l'absence : la clim suit toujours son programme.");
};
$('back').onclick = () => {
  flush();
  setAway(room(), orders.back(), false, "Le hub n'a pas enlevé l'absence. Réessaie, ou enlève-la dans l'app Cozytouch.");
};

/** Pas de réponse à une commande : on regarde si elle est passée, et on renvoie seulement ce qui manque. */
async function confirm(from, target, steps) {
  message = 'Connexion instable, je vérifie…';
  draw();
  for (let attempt = 0; attempt < 2; attempt++) {
    await pause(3000);
    const now = rooms(await from.devices()).find((r) => r.id === target.id);
    const missing = steps.filter(([id, value]) => !same(now?.values.get(id), value));
    if (missing.length) {
      try { for (const [id, value] of missing) await from.write(target.id, id, value); } catch (error) {
        if (!(error instanceof cloud.Unreachable) || attempt) throw error;
        continue;
      }
    }
    message = '';
    draw();
    return;
  }
}

/** Affiche le changement tout de suite, l'envoie, puis relit la clim. */
function command(target, steps, run, noted = []) {
  const from = source;
  const before = new Map(target.values);
  remember(target, [...steps, ...noted], target.raw || before);
  message = '';
  generation++;
  pending++;
  for (const [id, value] of steps) target.values.set(id, value);
  hold(target.id, steps);
  const service = steps.find(([id]) => id === CAP.service);
  if (service && target.values.has(CAP.running)) target.values.set(CAP.running, service[1]);
  draw();
  queue = queue.then(async () => {
    if (from !== source) return;
    try {
      try {
        if (run) await run(from, target, steps);
        else for (const [id, value] of steps) await from.write(target.id, id, value);
      } catch (error) {
        if (!(error instanceof cloud.Unreachable)) throw error;
        await confirm(from, target, steps);
      }
    } catch (error) {
      if (from !== source) return;
      held.delete(target.id);
      for (const [id, value] of steps) if (target.values.get(id) === value) target.values.set(id, before.get(id));
      if (before.has(CAP.running)) target.values.set(CAP.running, before.get(CAP.running));
      failed(error);
    }
  }).finally(() => {
    pending--;
    if (!pending && from === source && list.length) {
      for (const delay of [2000, SETTLE + 1000]) setTimeout(() => { if (!pending && !drag && !editing && list.length) refresh(); }, delay);
    }
  });
}

// Les appuis rapprochés sur + et − ne font partir qu'une seule commande.
let drag = null;
function nudge(direction) {
  const me = room();
  expire(me);
  const r = read(me);
  drag ??= { me, start: me.values.get(r.targetCap), cap: r.targetCap };
  generation++;
  const next = Math.min(r.max, Math.max(r.min, r.target + direction * r.step));
  me.values.set(r.targetCap, String(next));
  draw();
  clearTimeout(drag.timer);
  drag.timer = setTimeout(flush, 700);
}
function flush() {
  if (!drag) return;
  const { me, start, cap, timer } = drag;
  clearTimeout(timer);
  drag = null;
  const value = Number(me.values.get(cap));
  me.values.set(cap, start);
  if (value === Number(start)) return draw();
  command(me, orders.target(me, value));
}

function setMode(m) {
  flush();
  const me = room();
  store.set('mode.' + me.id, m.id);
  const { paused, pausedByPlan } = activity(me, new Date());
  command(me, paused || pausedByPlan ? orders.start(me, m) : orders.mode(m));
}
/** Le dernier mode choisi dans cette pièce, sinon le premier disponible. */
function preferred(me, r) {
  const last = MODES.find((m) => m.id === store.get('mode.' + me.id));
  return r.modes.includes(last) ? last : r.modes[0];
}
function togglePower() {
  flush();
  const me = room();
  const r = read(me);
  if (activity(me, new Date()).paused) return setMode(r.mode);
  if (r.on) {
    store.set('mode.' + me.id, r.mode.id);
    return command(me, orders.off(me, new Date()), switchOff);
  }
  setMode(preferred(me, r));
}

function leave() {
  source = cloud;
  editing = null;
  clearTimeout(drag?.timer);
  drag = null;
  cloud.logout();
  message = '';
  askLogin();
}

$('power').onclick = togglePower;
$('down').onclick = () => nudge(-1);
$('up').onclick = () => nudge(1);
$('logout').onclick = $('leave').onclick = leave;
$('retry').onclick = () => { wait('Chargement…'); refresh(); };
$('demo').onclick = () => { source = demo; wait('Chargement…'); refresh(); };
$('form').onsubmit = async (event) => {
  event.preventDefault();
  $('submit').disabled = true;
  $('login-error').textContent = '';
  try {
    await cloud.login($('email').value, $('password').value);
    $('password').value = '';
    source = cloud;
    wait('Recherche de ta clim…');
    await refresh();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    $('submit').disabled = false;
  }
};

const idle = () => document.hidden || !list.length || pending || drag || editing;
setInterval(() => { if (!idle()) refresh(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else if (!idle()) refresh(); });

if (cloud.connected()) refresh(); else askLogin();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (cloud.connected()) notify.renew().catch(() => {}); // retenté à la prochaine ouverture
