// Traduit les « capabilities » numérotées d'Atlantic en réglages lisibles, et inversement.
export const CAP = {
  service: 7, heat: 40, ambient: 117, override: 157, overrideFor: 158, overrideLeft: 159,
  heatMin: 160, heatMax: 161, coolMin: 162, coolMax: 163, available: 166, cool: 177, running: 181,
  program: 184, controlsNow: 217, step: 294, name: 154, supported: 100022, controls: 100023,
  hubAway: 152, hubWindow: 222, // sur le hub : absence en cours, et ses dates
  powerful: 100505, speeds: 100800, fan: 100801, quiet: 100802, swing: 100804,
};

export const MODES = [
  { id: 'heat', raw: '4', bit: 16, label: 'Chaud', ground: '#FF9E7A', shade: '#E8805A', icon: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5' },
  { id: 'cool', raw: '3', bit: 8, label: 'Froid', ground: '#8CCBF0', shade: '#69AFD9', icon: 'M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5' },
  { id: 'auto', raw: '1', bit: 6, label: 'Auto', ground: '#C6B8E6', shade: '#A999CF', icon: 'M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4' },
  { id: 'dry', raw: '8', bit: 256, label: 'Sec', ground: '#F3CF6B', shade: '#DDB445', icon: 'M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11' },
  { id: 'fan', raw: '7', bit: 128, label: 'Air', ground: '#B9C9CC', shade: '#9BAFB3', icon: 'M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7' },
];

const SPEEDS = { auto: ['5', 'Auto'], low: ['1', 'Douce'], medium: ['2', 'Moy.'], high: ['3', 'Forte'] };
const SPEED_SETS = [['low', 'medium', 'high'], ['low', 'high'], ['auto', 'low', 'medium', 'high'], ['auto', 'low', 'high'], ['auto']];

const isRoom = (p) => (p >= 26 && p <= 30) || (p >= 97 && p <= 111);

export function values(device) {
  // Le serveur envoie une liste de { capabilityId, value }.
  return new Map((device.capabilities || []).map((c) => [Number(c.capabilityId), c.value == null ? null : String(c.value).trim()]));
}

export function rooms(devices) {
  // L'absence se règle sur le hub, pour toutes ses pièces à la fois.
  const hubs = devices.map((d) => ({ id: d.deviceId, values: values(d) })).filter((h) => h.values.has(CAP.hubAway) && h.values.has(CAP.hubWindow));
  return devices.filter((d) => isRoom(d.productId) && values(d).has(CAP.service))
    .map((d) => ({ id: d.deviceId, fallback: d.customName || d.name || 'Clim', values: values(d), hub: hubs.find((h) => h.id === d.masterDeviceId) || null }));
}

// Premier jour (lundi) de chaque planning : format récent, puis ancien.
const WEEKS = { heat: [100320, 196], cool: [100327, 203] };

const OFF_SLOT = 1; // troisième valeur d'un créneau : 1 = arrêt
const SLOTS = 10; // une journée est toujours stockée sur dix cases

/** Le planning : { first, scale, days }, lundi en premier. Un créneau = { minute, temp, state }. */
export function week(room, kind) {
  for (const first of WEEKS[kind]) {
    let scale = 1;
    const days = Array.from({ length: 7 }, (_, day) => {
      let slots;
      try { slots = JSON.parse(room.values.get(first + day) || '[]'); } catch { slots = []; }
      return (Array.isArray(slots) ? slots : [])
        .filter((s) => Array.isArray(s) && s.some((n) => Number(n)))
        .map(([minute, temp, state = 0]) => {
          if (temp > 40) scale = 100; // certains appareils comptent en centièmes de degré
          return { minute: Number(minute), temp: temp > 40 ? temp / 100 : Number(temp), state: Number(state) };
        })
        .sort((x, y) => x.minute - y.minute);
    });
    if (days.some((d) => d.length)) return { first, scale, days };
  }
  return null;
}
export const isOff = (slot) => slot.state === OFF_SLOT || slot.temp < 5;

/** Ce que le planning demande à cet instant, et ce qui vient après : { now, next, days } (days = 0 pour aujourd'hui). */
export function agenda({ days }, date) {
  const today = (date.getDay() + 6) % 7;
  const minute = date.getHours() * 60 + date.getMinutes();
  let now = days[today].findLast((s) => s.minute <= minute) || null;
  for (let back = 1; back <= 7 && !now; back++) now = days[(today - back + 7) % 7].at(-1) || null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const next = days[(today + ahead) % 7].find((s) => ahead || s.minute > minute);
    if (next) return { now, next, days: ahead };
  }
  return { now, next: null, days: 0 };
}

/** Le prochain créneau qui n'est pas un arrêt : { slot, minutes } d'ici là. */
function nextActive({ days }, date) {
  const today = (date.getDay() + 6) % 7;
  const minute = date.getHours() * 60 + date.getMinutes();
  for (let ahead = 0; ahead <= 7; ahead++) {
    const slot = days[(today + ahead) % 7].find((s) => (ahead || s.minute > minute) && !isOff(s));
    if (slot) return { slot, minutes: ahead * 1440 + slot.minute - minute };
  }
  return null;
}

/**
 * Pendant un arrêt prévu : ce qu'il faut pour lancer la clim tout de suite et rendre la main au programme.
 * C'est la clim qui compte le temps, en heures entières de 1 à 24 : le retour se fait même app fermée.
 */
export function boost(room, date, mode) {
  const r = read(room);
  if (r.program === null || r.override || !room.values.has(CAP.override) || !room.values.has(CAP.overrideFor)) return null;
  const m = r.mode || mode;
  if (!['heat', 'cool'].includes(m?.id)) return null;
  const plan = week(room, m.id);
  const slot = plan && agenda(plan, date).now;
  const next = plan && nextActive(plan, date);
  if (!slot || !isOff(slot) || !next) return null;
  const until = Math.min(24, Math.max(1, Math.ceil(next.minutes / 60)));
  return {
    mode: m,
    temp: r.on && !r.program ? r.target : next.slot.temp, // déjà réglée à la main : on garde sa température
    hours: [...[1, 2, 4].filter((h) => h < until), until],
    until,
  };
}

const YEAR = 365 * 86400;
/** L'absence enregistrée dans le hub : { started, until }, ou null. `until` (en ms) est null sans date de retour. */
export function away(room, date) {
  const state = room.hub?.values.get(CAP.hubAway);
  if (state !== '1' && state !== '2') return null;
  const [from = 0, until = 0] = (room.hub.values.get(CAP.hubWindow) || '').match(/\d+/g)?.map(Number) || [];
  const now = date.getTime() / 1000;
  if (until && until <= now) return null;
  return { started: state === '1' || from <= now, from: from * 1000, until: until && until - from < YEAR ? until * 1000 : null };
}

/** Suit-elle le programme en ce moment, et est-elle vraiment en route ? */
export function activity(room, date) {
  const r = read(room);
  const plan = r.program !== null && !r.override ? week(room, r.cooling ? 'cool' : 'heat') : null;
  const follows = plan && agenda(plan, date);
  const stopped = room.values.has(CAP.running) && Number(room.values.get(CAP.running)) === 0;
  const pausedByPlan = Boolean(r.program && follows?.now && isOff(follows.now));
  return {
    follows,
    pausedByPlan,
    paused: r.on && r.program === true && !r.override && (pausedByPlan || stopped), // arrêtée par le programme
    waiting: r.on && !r.program && stopped, // demandée, mais la clim ne tourne pas
  };
}

/** Ce que la clim accepte dans une journée. */
export function limits(room, kind) {
  const num = (id, other) => { const n = Number(room.values.get(id)); return n > 0 ? n : other; };
  const cool = kind === 'cool';
  return {
    slots: Math.min(SLOTS, num(306, 8)), // créneaux par jour
    every: num(295, 15), // les heures tombent sur cette grille, en minutes
    gap: num(296, 0), // écart minimal entre deux créneaux
    min: num(cool ? CAP.coolMin : CAP.heatMin, cool ? 18 : 16),
    max: num(cool ? CAP.coolMax : CAP.heatMax, 30),
    step: num(CAP.step, 0.5),
  };
}

/** La raison pour laquelle une journée ne peut pas être enregistrée, ou null. */
export function problem(slots, before, { gap }) {
  if (!slots.length) return 'Garde au moins un horaire.';
  const sorted = [...slots].sort((a, b) => a.minute - b.minute);
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = [sorted[i - 1].minute, sorted[i].minute];
    if (a === b) return 'Deux horaires sont identiques.';
    const known = before.some((s, n) => s.minute === a && before[n + 1]?.minute === b);
    if (b - a < gap && !known) return `Laisse au moins ${gap} minutes entre deux horaires.`;
  }
  return null;
}

export function read(room) {
  const v = room.values;
  const num = (id, other = null) => {
    const raw = v.get(id);
    const n = raw == null || raw === '' ? NaN : Number(raw);
    return Number.isFinite(n) ? n : other;
  };
  const flag = (id) => (v.has(id) ? num(id) === 1 : null);
  const offered = num(CAP.available) || num(CAP.supported) || 24;
  const mode = MODES.find((m) => num(CAP.service) === Number(m.raw)) || null;
  const running = MODES.find((m) => num(CAP.running) === Number(m.raw)) || null;
  const cooling = mode?.id === 'cool' || mode?.id === 'dry' || (mode?.id === 'auto' && running?.id === 'cool');
  const ambient = num(CAP.ambient);
  const quiet = flag(CAP.quiet);
  const fans = v.has(CAP.fan) ? (SPEED_SETS[num(CAP.speeds)] || SPEED_SETS[2]).map((s) => SPEEDS[s]) : [];
  if (quiet !== null) fans.splice(fans[0]?.[0] === '5' ? 1 : 0, 0, ['quiet', 'Silence']);
  const name = v.get(CAP.name);
  return {
    name: name && name.toLowerCase() !== 'unknown' ? name : room.fallback,
    on: mode !== null,
    mode,
    modes: MODES.filter((m) => m.bit & offered),
    cooling,
    targetCap: cooling ? CAP.cool : CAP.heat,
    target: num(cooling ? CAP.cool : CAP.heat),
    min: num(cooling ? CAP.coolMin : CAP.heatMin, cooling ? 18 : 16),
    max: num(cooling ? CAP.coolMax : CAP.heatMax, 30),
    step: num(CAP.step) || 0.5,
    ambient: ambient ? ambient : null, // 0 veut dire « pas de mesure »
    fans,
    fan: quiet ? 'quiet' : String(num(CAP.fan, '')),
    swing: flag(CAP.swing),
    powerful: flag(CAP.powerful),
    program: v.has(CAP.program) && (num(CAP.controls) || num(CAP.controlsNow) || 3) & 2 ? num(CAP.program) === 1 : null,
    override: num(CAP.override) === 1,
    left: num(CAP.overrideLeft, 0), // minutes avant le retour au programme
  };
}

const lift = (room) => (read(room).override ? [[CAP.override, '0']] : []);

/** Le programme demande-t-il l'arrêt à cette heure-ci ? */
function planStops(room, date) {
  const { mode } = read(room);
  const plan = ['heat', 'cool'].includes(mode?.id) && week(room, mode.id);
  const slot = plan && agenda(plan, date).now;
  return Boolean(slot && isOff(slot));
}

/** Écritures à envoyer, dans l'ordre : [capability, valeur]. */
export const orders = {
  mode: (m) => [[CAP.service, m.raw]],
  // Démarrer tout de suite, même si le programme demande l'arrêt à cette heure-ci.
  start: (room, m) => [...lift(room), [CAP.program, '0'], [CAP.service, m.raw]],
  // Le programme repart toujours sans température temporaire.
  program: (room, on) => [...lift(room), [CAP.program, on ? '1' : '0']],
  resume: (room) => lift(room),
  // Au retour, la clim reprend le réglage qu'elle avait : on la laisse donc sous programme, sans dérogation.
  leave: (room) => [...lift(room), ...(read(room).program === false ? [[CAP.program, '1']] : [])],
  // Le hub veut toujours une fin : sans date de retour, on met un an.
  away: (now, until) => [[CAP.hubWindow, `[${now},${until ?? now + YEAR}]`], [CAP.hubAway, '1']],
  back: () => [[CAP.hubWindow, '[0,0]'], [CAP.hubAway, '0']],
  // L'ordre compte : la durée ne démarre que si elle arrive après la dérogation. Et le programme vient en dernier,
  // sinon l'arrêt qu'il prévoit coupe un instant une clim qui tournait en manuel.
  boost(room, { mode, temp }, hours) {
    const r = read(room);
    return [
      ...(r.on ? [] : [[CAP.service, mode.raw]]),
      [CAP.override, '1'],
      [mode.id === 'cool' ? CAP.cool : CAP.heat, temp.toFixed(1)],
      [CAP.overrideFor, String(hours * 60)],
      ...(r.program ? [] : [[CAP.program, '1']]),
    ];
  },
  // Éteindre une pièce en manuel la remet sous programme, tant que la clim tourne encore.
  // Si le programme est lui-même à l'arrêt, il suffit : la clim garde son mode et repart au prochain horaire.
  off(room, date) {
    const { program, override } = read(room);
    const enough = (program === false || override) && planStops(room, date);
    return [...lift(room), ...(program === false ? [[CAP.program, '1']] : []), ...(enough ? [] : [[CAP.service, '0']])];
  },
  /** La même journée pour chaque jour donné (0 = lundi). */
  week({ first, scale }, days, slots) {
    const triplets = first >= 100000;
    const rows = [...slots].sort((a, b) => a.minute - b.minute)
      .map((s) => [s.minute, Math.round(s.temp * scale * 100) / 100, ...(triplets ? [s.state] : [])]);
    while (rows.length < SLOTS) rows.push(triplets ? [0, 0, 0] : [0, 0]);
    return days.map((day) => [first + day, JSON.stringify(rows)]);
  },
  target(room, value) {
    const r = read(room);
    const order = [r.targetCap, value.toFixed(1)];
    if (!r.program || r.override) return [order]; // pendant une durée choisie, seule la température change
    // Régler la température à la main sort du programme, pour que la valeur tienne jusqu'à l'arrêt.
    return [[CAP.program, '0'], order];
  },
  fan(room, value) {
    if (value === 'quiet') return [[CAP.quiet, '1']];
    return [...(read(room).fan === 'quiet' ? [[CAP.quiet, '0']] : []), [CAP.fan, value]];
  },
  toggle: (id, on) => [[id, on ? '1' : '0']],
};
