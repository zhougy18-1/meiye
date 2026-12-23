// A successful empty result is cached; a failed request is not an empty ledger.
export function createLazyAuditLoader(fetchAudits, { data, loading, errors }) {
  const pending = new Map();
  let generation = 0;

  function load(id, { force = false } = {}) {
    if (pending.has(id)) return pending.get(id);
    if (!force && Object.hasOwn(data, id)) return Promise.resolve(data[id]);
    const version = generation;
    loading[id] = true;
    delete errors[id];
    const task = Promise.resolve().then(() => fetchAudits(id)).then(rows => {
      if (version === generation) data[id] = rows;
      return rows;
    }).catch(error => {
      if (version === generation) errors[id] = '审计记录加载失败，请稍后重试';
      throw error;
    }).finally(() => {
      if (version === generation) loading[id] = false;
      if (pending.get(id) === task) pending.delete(id);
    });
    pending.set(id, task);
    return task;
  }

  function reset() {
    generation++;
    pending.clear();
    for (const state of [data, loading, errors]) Object.keys(state).forEach(key => delete state[key]);
  }

  return { load, reset };
}
