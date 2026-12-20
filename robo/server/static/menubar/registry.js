// Kişisel 3B oda kaydı (rooms/index.json). Elle modellenmiş oda, kaydındaki "device" kimliğine aittir:
// başka bir cihazla bağlanan kullanıcı o odayı görmez, kendi LIDAR haritasından yalnız zemin + duvar alır.
const getJson = async (url) => {
  try { const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4000) }); return r.ok ? await r.json() : null; } catch { return null; }
};

// bağlı cihaz: {id, configured}; /api/setup yoksa (eski sunucu) /api/state'ten okunur
export const setup = (async () => {
  const s = await getJson('/api/setup');
  if (s) return { id: s.device_id, configured: s.configured };
  const st = await getJson('/api/state');
  return { id: st?.device?.id || '', configured: st?.configured };
})();

export const myRooms = async () => {
  const [{ id }, reg] = await Promise.all([setup, getJson(new URL('rooms/index.json', import.meta.url))]);
  return (reg?.rooms || []).filter((r) => !r.device || r.device === id);
};

// kişisel oda adları ("labels": {"1": "Ana oda"}); kaydı olmayan kullanıcıda "Oda N"
const labels = {};
for (const r of await myRooms()) Object.assign(labels, r.labels);
export const roomLabel = (id) => labels[id] ?? `Oda ${id}`;
