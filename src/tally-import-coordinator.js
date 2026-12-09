// A restart loses only this scheduling state; XML and completion remain in RDS.
export const tallyFinalizationRequested=state=>state.import_status==='indexing'||state.indexing_requested===true;

export async function tallyImportRunning(sql,id) {
  // The importer holds this transaction lock on every instance. Release the
  // short probe transaction immediately; never retain a session-level lock.
  return sql.begin(async tx=>{
    const [lock]=await tx`SELECT pg_try_advisory_xact_lock(hashtext(${id})) AS acquired`;
    return !lock.acquired;
  });
}

export function createTallyImportCoordinator(importSession) {
  const pending = new Map();
  return {
    isPending: id => pending.has(id),
    advance(id) {
      if (pending.has(id)) return pending.get(id);
      // The caller awaits one committed step. Progress does not depend on a
      // background loop surviving after its HTTP response has been sent.
      const task=Promise.resolve().then(()=>importSession(id)).finally(()=>pending.delete(id));
      pending.set(id,task);
      return task;
    },
    start(id) {
      if (pending.has(id)) return pending.get(id);
      const task = Promise.resolve().then(async () => {
        let result;
        do { result=await importSession(id); } while(result?.status==='indexing');
        return result;
      })
        // Importer records failures. A rejected task must not terminate CRM.
        .catch(() => undefined).finally(() => pending.delete(id));
      pending.set(id, task);
      return task;
    }
  };
}
