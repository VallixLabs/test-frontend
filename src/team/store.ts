import { useCallback, useEffect, useRef, useState } from 'react';

import { cache, teamApi, type Task, type TaskFields } from './api';
import { useEvery, useLater, type Say } from './ui';

/**
 * The tasks on this page. Every change is shown at once and sent after; the changes of one task are sent in the order
 * they were made. A task made here keeps the id the page gave it, so nothing on the screen is replaced when the server
 * answers. The tasks last read are kept for this tab, so the page opens with them and then reads the new ones.
 */
export type Change = Partial<TaskFields>;
export type TaskStore = ReturnType<typeof useTasks>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function useTasks(me: string, onError: (e: unknown) => void, say: Say) {
  const key = `tasks:${me}`;
  const [tasks, setTasks] = useState<Task[] | null>(() => cache.get<Task[]>(key));
  const [saving, setSaving] = useState(0);
  const now = useRef(tasks);
  const s = useRef({ pending: 0, epoch: 0, failed: false, last: new Map<string, Promise<void>>(), server: new Map<string, Promise<string>>(), page: new Map<string, string>() }).current;
  const later = useLater();
  const undos = useRef<(() => void)[]>([]);

  const show = useCallback((f: (l: Task[]) => Task[]) => { now.current = f(now.current ?? []); setTasks(now.current); }, []);
  useEffect(() => {
    if (!tasks) return;
    const t = setTimeout(() => {
      const known = new Map([...s.page].map(([sid, id]) => [id, sid]));      // after a reload only the server's ids count
      cache.set(key, tasks.filter((x) => !s.server.has(x.id) || known.has(x.id)).map((x) => ({ ...x, id: known.get(x.id) ?? x.id })));
    }, 400);
    return () => clearTimeout(t);
  }, [tasks, key, s]);

  const load = useCallback(() => {
    if (s.pending) return;                             // the answers of the changes on their way bring the new state
    const n = s.epoch;
    teamApi.tasks().then((l) => {
      if (n !== s.epoch) return;                       // a change was made meanwhile: this reading is old
      const old = new Map((now.current ?? []).map((t) => [t.id, t]));
      show(() => l.map((t) => ({ ...t, id: s.page.get(t.id) ?? t.id })).filter((t) => !later.has(t.id))
        .map((t) => { const o = old.get(t.id); return o && same(o, t) ? o : t; }));
    }).catch(onError);
  }, [s, later, show, onError]);
  useEffect(load, [load]);
  useEvery(20_000, load);

  /** Send a change of task `id` after the ones before it. `call` gets the id the server knows. */
  const send = useCallback((id: string, call: (sid: string) => Promise<Task | void>, making = false) => {
    s.pending++; s.epoch++; setSaving(s.pending);
    const before = s.last.get(id) ?? Promise.resolve();
    const mine: Promise<void> = before.then(async () => {
      try {
        const t = await call(making ? id : await (s.server.get(id) ?? id));
        if (t && s.last.get(id) === mine) show((l) => l.map((x) => (x.id === id ? { ...t, id } : x)));
      } catch (e) {
        s.failed = true;
        onError(e);
      }
    }).finally(() => {
      s.pending--; s.epoch++; setSaving(s.pending);
      if (s.last.get(id) === mine) s.last.delete(id);
      if (s.failed && !s.pending) { s.failed = false; load(); }       // show what the server has
    });
    s.last.set(id, mine);
  }, [s, show, load, onError]);

  /** Change a task. `remember`: Undo can take it back (typing is not remembered, the field has its own undo). Returns
   *  what takes this one change back. */
  const edit = useCallback((id: string, change: Change, remember = true): (() => void) => {
    const t = now.current?.find((x) => x.id === id);
    if (!t) return () => {};
    const before = Object.fromEntries(Object.keys(change).map((k) => [k, t[k as keyof TaskFields]])) as Change;
    const back = () => { undos.current = undos.current.filter((u) => u !== back); edit(id, before, false); };
    if (same(before, change)) return back;
    if (remember) undos.current.push(back);
    show((l) => l.map((x) => (x.id === id ? { ...x, ...change, updated_at: new Date().toISOString() } : x)));
    send(id, (sid) => teamApi.editTask(sid, change));
    return back;
  }, [send, show]);

  /** Add a task under the page's own `id`. When the server refuses it, the task goes and `refused` gets it back. */
  const add = useCallback((id: string, f: TaskFields, refused: (t: Task) => void) => {
    const at = new Date().toISOString();
    show((l) => [...l, { ...f, id, created_by: me, created_at: at, updated_at: at, can_edit: true }]);
    let made: (sid: string) => void, not: (e: unknown) => void;
    const sid = new Promise<string>((a, b) => { made = a; not = b; });
    sid.catch(() => { /* told below; later changes of the task fail with it */ });
    send(id, async () => {
      try {
        const t = await teamApi.createTask(f);
        s.page.set(t.id, id); made(t.id);
        return t;
      } catch (e) {
        not(e);
        const t = now.current?.find((x) => x.id === id);
        show((l) => l.filter((x) => x.id !== id));
        if (t) refused(t);
        throw e;
      }
    }, true);
    s.server.set(id, sid);
  }, [me, send, show, s]);

  const undo = useCallback(() => {
    const u = undos.current.pop();
    if (u) { u(); say('Undone.'); } else say('Nothing to undo.');
  }, [say]);

  /** The task goes from the page at once and from the server a few seconds later, so that Undo is only not sending it. */
  const remove = useCallback((id: string) => {
    const t = now.current?.find((x) => x.id === id);
    if (!t) return;
    s.epoch++;
    show((l) => l.filter((x) => x.id !== id));
    const back = () => { if (later.cancel(id)) { s.epoch++; show((l) => [...l, t]); } };
    undos.current.push(back);
    const forget = () => { undos.current = undos.current.filter((u) => u !== back); };
    later.add(id, () => { forget(); send(id, (sid) => teamApi.deleteTask(sid)); });
    say(`Deleted “${t.title}”.`, () => { forget(); back(); });
  }, [s, later, send, show, say]);

  return { tasks, saving: saving > 0, edit, add, remove, undo };
}
