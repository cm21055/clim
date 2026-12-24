// Traduit les « capabilities » numérotées d'Atlantic en réglages lisibles, et inversement.
export const CAP = {
  service: 7, heat: 40, ambient: 117, override: 157,
  heatMin: 160, heatMax: 161, coolMin: 162, coolMax: 163, available: 166, cool: 177, running: 181,
  program: 184, controlsNow: 217, step: 294, name: 154, supported: 100022, controls: 100023,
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
  return devices.filter((d) => isRoom(d.productId) && values(d).has(CAP.service))
    .map((d) => ({ id: d.deviceId, fallback: d.customName || d.name || 'Clim', values: values(d) }));
}

// Premier jour (lundi) de chaque planning : format récent, puis ancien.
const WEEKS = { heat: [100320, 196], cool: [100327, 203] };

/** Le planning de la semaine, lundi en premier : des listes de { minute, temp }, temp null pour un arrêt. */
export function week(room, kind) {
  for (const first of WEEKS[kind]) {
    const days = Array.from({ length: 7 }, (_, day) => {
      let slots;
      try { slots = JSON.parse(room.values.get(first + day) || '[]'); } catch { slots = []; }
      return (Array.isArray(slots) ? slots : [])
        .filter((s) => Array.isArray(s) && s.some((n) => Number(n)))
        .map(([minute, temp, state]) => ({ minute: Number(minute), temp: Number(state) === 1 ? null : temp > 40 ? temp / 100 : Number(temp) }))
        .sort((a, b) => a.minute - b.minute);
    });
    if (days.some((d) => d.length)) return days;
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
  };
}

/** Écritures à envoyer, dans l'ordre : [capability, valeur]. */
export const orders = {
  mode: (m) => [[CAP.service, m.raw]],
  // Éteindre une pièce en manuel la remet sous programme pour la prochaine fois.
  // Le programme part en premier, tant que la clim tourne encore.
  off: (room) => [...(read(room).program === false ? [[CAP.program, '1']] : []), [CAP.service, '0']],
  target(room, value) {
    const r = read(room);
    const order = [r.targetCap, value.toFixed(1)];
    if (!r.program) return [order];
    // Régler la température à la main sort du programme, pour que la valeur tienne jusqu'à l'arrêt.
    return [...(r.override ? [[CAP.override, '0']] : []), [CAP.program, '0'], order];
  },
  fan(room, value) {
    if (value === 'quiet') return [[CAP.quiet, '1']];
    return [...(read(room).fan === 'quiet' ? [[CAP.quiet, '0']] : []), [CAP.fan, value]];
  },
  toggle: (id, on) => [[id, on ? '1' : '0']],
};
