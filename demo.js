// Fausse installation : deux pièces, avec les réglages qu'annonce une Murao.
const plan = {};
for (let day = 0; day < 7; day++) {
  plan[100320 + day] = day < 5 ? '[[390,20.5,0],[510,18,0],[1050,21,0],[1350,17,0]]' : '[[480,21,0],[1380,17,0]]';
  plan[100327 + day] = '[[720,25,0],[1320,0,1],[0,0,0]]';
}
const room = (deviceId, name, ambient, service, extra = {}) => ({
  deviceId, masterDeviceId: 9, productId: 27, name,
  capabilities: Object.entries({
    7: service, 40: '21', 117: ambient, 154: name, 157: '0', 158: '120', 159: '0', 160: '16', 161: '30', 162: '18', 163: '30',
    166: '411', 177: '26', 181: service, 184: '0', 294: '0.5', 100022: '415', 100023: '3391',
    100505: '0', 100800: '2', 100801: '5', 100802: '0', 100804: '0', ...plan, ...extra,
  }).map(([id, value]) => ({ capabilityId: Number(id), value })),
});
const hub = { deviceId: 9, productId: 63, capabilities: [{ capabilityId: 152, value: '0' }, { capabilityId: 222, value: '[0,0]' }] };
const all = [hub, room(1, 'Salon', '19', '4'), room(2, 'Chambre', '17.5', '0')];
export const devices = async () => structuredClone(all);
export async function write(deviceId, capabilityId, value) {
  await new Promise((done) => setTimeout(done, 400));
  const cap = (id) => all.find((d) => d.deviceId === deviceId).capabilities.find((c) => c.capabilityId === id);
  cap(capabilityId).value = value;
  if (capabilityId === 7) cap(181).value = value;
  if (capabilityId === 158 && cap(157).value === '1') cap(159).value = value;
  if (capabilityId === 157 && value === '0') cap(159).value = '0';
}
