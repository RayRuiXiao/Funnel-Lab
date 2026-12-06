// Results that depend on the events table (the market calendar, the team's milestones and kept
// web finds). Unlike survey answers, users change events at run time, so every write to `events`
// calls eventsChanged(), which drops these cached results. Small, in-process, oldest-first eviction.
const MAX = 200;
const store = new Map<string, unknown>();

export function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
  if (store.has(key)) return Promise.resolve(store.get(key) as T);
  return compute().then((v) => {
    if (store.size >= MAX) store.delete(store.keys().next().value!);
    store.set(key, v);
    return v;
  });
}

/** Call after any insert, update or delete on `events`. */
export const eventsChanged = () => store.clear();
