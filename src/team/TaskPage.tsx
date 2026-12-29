import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { usePageMeta } from '../site/seo';
import { connectCalendarUrl, teamApi, type CalEvent, type Status, type Task, type TaskFields } from './api';
import { dueText, eventOn, eventTime, iso, plus, showDay } from './days';
import { useTasks, type Change } from './store';
import { DuePicker, PRIORITIES, PRIORITY, TaskLine, TaskPanel, TimePicker, zone, type LineActs, type MenuKind } from './taskParts';
import { Dialog, errorText, Keys, KeysDialog, Menu, PeoplePicker, personName, Popover, TeamPage, useEvery, useKeys, type PageTools } from './ui';

/**
 * A person's tasks as one list to write in, like a page of notes. Enter makes the next line, and a line is a task from its
 * first words. The three dots of a line hold the rest: date, time, priority, who it is for, details. A task is for the
 * person who wrote it unless it is given to others: then it is on their list, and here only under "For others".
 *
 * The list is in the order of the dates, then of the priorities. While someone writes in it the lines stay where they are
 * (`held`), so a line does not run away from under the cursor. It is put in order when the list is left, or when a date or
 * a priority is changed. Every change shows at once and is sent after (store.ts). With Google Calendar connected, the
 * backend keeps an event for each dated task, and the week's own events are shown at the side.
 */
export default function TaskPage() {
  usePageMeta('/task');
  return <TeamPage path="/task">{(tools) => <Tasks key={tools.team.me} {...tools} />}</TeamPage>;
}

const PREFS = 'vallix.tasks.v2';
const RANK = { high: 0, medium: 1, low: 2 };
const DONE_SHOWN = 25;
const OUTCOME: Record<string, string> = {
  connected: 'Your Google Calendar is connected. Your dated tasks are being added to it.',
  other_account: 'Choose the Google account you are signed in with. The calendar was not connected.',
  failed: 'The calendar was not connected. Try again, and leave the calendar permission ticked.',
};
const KEYS: [string, [string[], string][]][] = [
  ['While you write', [[['Enter'], 'Next task'], [['ArrowUp', 'ArrowDown'], 'Move between tasks'], [['ctrl+/'], 'Options of the task'], [['ctrl+Enter'], 'Done, or not done'], [['Backspace'], 'Remove an empty task'], [['Escape'], 'Stop writing, choose the task']]],
  ['On a chosen task', [[['Enter'], 'Write in it'], [['j', 'ArrowDown'], 'Next task'], [['k', 'ArrowUp'], 'Previous task'], [['x', ' '], 'Done, or not done'], [['d'], 'Date'], [['t'], 'Time'], [['p'], 'Priority'], [['a'], 'Assign to'], [['e'], 'Notes and checklist'], [['Delete'], 'Delete']]],
  ['Anywhere', [[['n'], 'New task'], [['/', 'ctrl+k'], 'Find a task'], [['ctrl+z'], 'Undo'], [['g d'], 'Go to the tracker'], [['?'], 'This list']]],
];

const wantsCalendar = () => { try { return (JSON.parse(localStorage.getItem(PREFS) ?? '{}') as { calendar?: boolean }).calendar !== false; } catch { return true; } };
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`);
const allRows = () => [...document.querySelectorAll<HTMLElement>('[data-task]')];
/** Put the focus on a line, or at `column` of its text. */
function goTo(row: HTMLElement, column?: number) {
  const field = row.querySelector('textarea')!;
  if (column === undefined) row.focus({ preventScroll: true });
  else { field.focus({ preventScroll: true }); field.setSelectionRange(column, column); }
  row.scrollIntoView({ block: 'nearest' });
}
const END = 1e6;                                       // a column past every title

const blank = (me: string): Task => {
  const at = new Date().toISOString();
  return { id: crypto.randomUUID(), title: '', notes: '', status: 'todo', priority: 'medium', due: null, due_time: null, tz: zone(), checklist: [], everyone: false, assignees: [me], created_by: me, created_at: at, updated_at: at, can_edit: true };
};
const fieldsOf = ({ title, notes, status, priority, due, due_time, tz, checklist, everyone, assignees }: Task): TaskFields =>
  ({ title, notes, status, priority, due, due_time, tz, checklist, everyone, assignees });
const inOrder = (a: Task, b: Task) => (a.due ?? '9').localeCompare(b.due ?? '9') || RANK[a.priority] - RANK[b.priority]
  || (a.due_time ?? '99').localeCompare(b.due_time ?? '99') || a.created_at.localeCompare(b.created_at);

function Tasks({ team, onError, say }: PageTools) {
  const [params, setParams] = useSearchParams();
  const store = useTasks(team.me, onError, say);
  const { tasks, edit } = store;
  const [calendar, setCalendar] = useState(wantsCalendar);
  const [opened, setOpened] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ kind: MenuKind; id: string; at: HTMLElement; writing: boolean } | null>(null);
  const [dialog, setDialog] = useState<'keys' | 'find' | null>(null);
  const [unfolded, setUnfolded] = useState({ others: false, done: false, allDone: false });
  const [outcome, setOutcome] = useState(() => OUTCOME[params.get('calendar') ?? ''] ?? '');
  const [today, setToday] = useState(() => iso(new Date()));

  useEffect(() => { if (params.has('calendar')) setParams({}, { replace: true }); }, [params, setParams]);
  useEffect(() => { try { localStorage.setItem(PREFS, JSON.stringify({ calendar })); } catch { /* storage is a convenience */ } }, [calendar]);
  useEvery(20_000, () => setToday(iso(new Date())));

  // ---- the person's own calendar: the week ahead
  const [linked, setLinked] = useState<boolean | null>(null);
  const [calErr, setCalErr] = useState('');
  const [week, setWeek] = useState<CalEvent[]>([]);
  const [calN, setCalN] = useState(0);
  useEffect(() => {
    if (!calendar) return;
    let alive = true;
    teamApi.calendar(today, plus(today, 7)).then((r) => { if (alive) { setLinked(r.connected); setWeek(r.events); setCalErr(''); } })
      .catch((e) => { if (alive) setCalErr(errorText(e)); });
    return () => { alive = false; };
  }, [calendar, today, calN]);

  // ---- the lines: the open tasks that are this person's, and the lines that are not tasks yet
  const [fresh, setFresh] = useState<Task[]>([]);
  const freshNow = useRef(fresh);                      // read by events that come before the next drawing
  const putFresh = useCallback((f: (l: Task[]) => Task[]) => { freshNow.current = f(freshNow.current); setFresh(freshNow.current); }, []);
  const isFresh = (id: string) => freshNow.current.some((x) => x.id === id);
  const [held, setHeld] = useState<string[] | null>(null);
  const { lines, others, done } = useMemo(() => {
    const at = held && new Map(held.map((id, i) => [id, i]));
    const mine = (t: Task) => t.everyone || t.assignees.includes(team.me) || !!at?.has(t.id);
    const open = (tasks ?? []).filter((t) => t.status !== 'done');
    const l = [...open.filter(mine), ...fresh].sort(inOrder);
    if (at) l.sort((a, b) => (at.get(a.id) ?? END) - (at.get(b.id) ?? END));
    return { lines: l, others: open.filter((t) => !mine(t)).sort(inOrder), done: (tasks ?? []).filter((t) => t.status === 'done').sort((a, b) => b.updated_at.localeCompare(a.updated_at)) };
  }, [tasks, fresh, held, team.me]);
  const lineIds = useRef<string[]>([]);
  useLayoutEffect(() => { lineIds.current = lines.map((t) => t.id); });
  const none = !!tasks && !lines.length;
  useEffect(() => { if (none) putFresh(() => [blank(team.me)]); }, [none, putFresh, team.me]);       // an empty list starts with a line

  // ---- the focus stays with the work: on the task after it moved, or on its neighbour after it left the list
  const want = useRef<{ id: string; column?: number } | null>(null);
  useLayoutEffect(() => {
    const w = want.current;
    if (!w) return;
    want.current = null;
    const row = rowOf(w.id);
    if (row) goTo(row, w.column);
  });
  const chosen = () => document.activeElement?.closest<HTMLElement>('[data-task]')?.dataset.task ?? null;
  const writing = () => !!document.activeElement?.matches('[data-task] textarea');
  const beside = (id: string, first = 1) => { const l = allRows(), i = l.findIndex((r) => r.dataset.task === id); return (l[i + first] ?? l[i - first])?.dataset.task ?? null; };
  /** The line `id` is about to go: its neighbour gets the focus if the line has it. */
  const hop = (id: string, first = 1) => {
    if (chosen() !== id) return;
    const to = beside(id, first);
    if (to) want.current = { id: to, column: writing() ? END : undefined };
  };

  const newLine = (after?: string) => {
    const t = blank(team.me);
    putFresh((l) => [...l.filter((x) => x.title), t]);
    setHeld((h) => { const l = [...(h ?? lineIds.current)], i = after ? l.indexOf(after) : -1; l.splice(i < 0 ? l.length : i + 1, 0, t.id); return l; });
    want.current = { id: t.id, column: 0 };
  };
  const change = (t: Task, c: Change) => {
    if (isFresh(t.id)) putFresh((l) => l.map((x) => (x.id === t.id ? { ...x, ...c } : x)));
    else if (!t.can_edit) { say('Only the person who made this task can change that.'); return; }
    else {
      const back = edit(t.id, c);
      if (c.assignees && !c.everyone && !c.assignees.includes(team.me)) say(`On the list of ${c.assignees.map((e) => personName(team.people, e)).join(', ')} now.`, back);
    }
    setHeld(null);
  };
  const setStatus = (t: Task, status: Status) => {
    if (t.status === status || isFresh(t.id)) return;
    if (status === 'done' || t.status === 'done') hop(t.id);
    setHeld(null);
    const back = edit(t.id, { status });
    if (status === 'done') say(`Done: ${t.title}`, back);
  };
  const remove = (t: Task, first = 1) => {
    if (!t.can_edit) { say('Only the person who made this task can delete it.'); return; }
    hop(t.id, first);
    if (opened === t.id) setOpened(null);
    setHeld((h) => h && h.filter((x) => x !== t.id));
    if (isFresh(t.id)) putFresh((l) => l.filter((x) => x.id !== t.id)); else store.remove(t.id);
  };
  const openMenu = (kind: MenuKind, t: Task, at: HTMLElement) => {
    if (!t.can_edit && kind !== 'main') { say('Only the person who made this task can change that.'); return; }
    setMenu({ kind, id: t.id, at, writing: writing() && chosen() === t.id });
  };

  // One object for all lines that never changes, so a line is drawn again only when its own task changes.
  const does: LineActs = {
    title: (t, title) => {
      const line = freshNow.current.find((x) => x.id === t.id);
      if (!line) { edit(t.id, { title }, false); return; }
      putFresh((l) => l.filter((x) => x.id !== t.id));
      store.add(t.id, { ...fieldsOf(line), title }, (x) => putFresh((l) => [...l, x]));
    },
    toggle: (t) => setStatus(t, t.status === 'done' ? 'todo' : 'done'),
    menu: openMenu,
    next: (t) => newLine(t.id),
    erase: (t) => { if (!isFresh(t.id) || lineIds.current.length > 1) remove(t, -1); },
    step: (t, n, column) => { const l = allRows(), to = l[l.findIndex((r) => r.dataset.task === t.id) + n]; if (to) goTo(to, column); },
    leave: (to) => {
      if (menu || (to as HTMLElement | null)?.closest?.('.tm-pop')) return;
      const at = (to as HTMLElement | null)?.closest?.<HTMLElement>('[data-task]')?.dataset.task;
      if (freshNow.current.some((x) => !x.title && x.id !== at) && lineIds.current.length > 1) putFresh((l) => l.filter((x) => x.title || x.id === at));
      if (!at) setHeld(null);
    },
  };
  const latest = useRef(does);
  useLayoutEffect(() => { latest.current = does; });
  const [acts] = useState<LineActs>(() => ({
    title: (...a) => latest.current.title(...a), toggle: (...a) => latest.current.toggle(...a), menu: (...a) => latest.current.menu(...a), next: (...a) => latest.current.next(...a),
    erase: (...a) => latest.current.erase(...a), step: (...a) => latest.current.step(...a), leave: (...a) => latest.current.leave(...a),
  }));
  const closePanel = () => { if (opened) { want.current = { id: opened }; setOpened(null); } };

  // ---- keys
  const step = (n: number) => {
    const l = allRows();
    if (!l.length) return;
    const row = document.activeElement?.closest<HTMLElement>('[data-task]') ?? (opened ? rowOf(opened) : null);
    const to = l[row ? Math.max(0, Math.min(l.length - 1, l.indexOf(row) + n)) : n > 0 ? 0 : l.length - 1];
    goTo(to);
    if (opened && !isFresh(to.dataset.task!)) setOpened(to.dataset.task!);
  };
  /** A key that acts on the task with the focus, or else on the open one. */
  const on = (f: (t: Task, row: HTMLElement) => void) => () => {
    const id = chosen() ?? opened, t = lines.find((x) => x.id === id) ?? tasks?.find((x) => x.id === id), row = id && rowOf(id);
    if (t && row) f(t, row); else say('Choose a task first, with J and K or the arrow keys.');
  };
  const menuKey = (kind: MenuKind) => on((t, row) => openMenu(kind, t, row.querySelector<HTMLElement>('.tm-dots')!));
  const toggle = on((t) => does.toggle(t)), del = on((t) => remove(t)), find = () => setDialog('find');
  useKeys({
    n: () => newLine(), c: () => newLine(), '/': find, 'ctrl+k': find, '?': () => setDialog('keys'), 'ctrl+z': store.undo, z: store.undo,
    j: () => step(1), k: () => step(-1), ArrowDown: () => step(1), ArrowUp: () => step(-1),
    Enter: on((_, row) => goTo(row, END)), x: toggle, ' ': toggle, Delete: del, Backspace: del, e: on((t) => { if (!isFresh(t.id)) setOpened(t.id); }),
    'ctrl+/': menuKey('main'), d: menuKey('due'), t: menuKey('time'), p: menuKey('priority'), a: menuKey('assign'),
    'ctrl+Enter': closePanel,
    Escape: (e) => {
      const el = e.target as HTMLElement;
      if (el.matches('input, textarea, select')) { el.blur(); document.querySelector<HTMLElement>('.tm-panel')?.focus(); }
      else if (opened) closePanel();
      else (document.activeElement as HTMLElement | null)?.blur();
    },
  });

  const openTask = opened ? tasks?.find((t) => t.id === opened) : undefined;
  const row = (t: Task) => <TaskLine key={t.id} t={t} today={today} open={t.id === opened} fresh={fresh.some((x) => x.id === t.id)} acts={acts} />;
  const menuTask = menu && (fresh.find((t) => t.id === menu.id) ?? tasks?.find((t) => t.id === menu.id));
  const back = () => {
    if (menu!.at.closest('[data-task]')) want.current = { id: menu!.id, column: menu!.writing ? END : undefined }; else menu!.at.focus();
    setMenu(null);
  };
  const picked = (c: Change) => { back(); change(menuTask!, c); };
  const fold = (k: 'others' | 'done', name: string, n: number) => (
    <button type="button" className="tm-fold" aria-expanded={unfolded[k]} onClick={() => setUnfolded((x) => ({ ...x, [k]: !x[k] }))}>{unfolded[k] ? '▾' : '▸'} {name} <small>{n}</small></button>
  );
  const mainMenu = (t: Task): { id: 'due' | 'time' | 'priority' | 'assign' | 'open' | 'delete'; label: string; hint?: string }[] => [
    ...(t.can_edit ? [
      { id: 'due' as const, label: 'Date', hint: t.due ? dueText(t.due, null, today) : '' }, { id: 'time' as const, label: 'Time', hint: t.due_time ?? '' },
      { id: 'priority' as const, label: 'Priority', hint: PRIORITY[t.priority] },
      { id: 'assign' as const, label: 'Assign to', hint: t.everyone ? 'All team' : t.assignees.map((e) => (e === team.me ? 'Me' : personName(team.people, e))).join(', ') },
    ] : []),
    ...(isFresh(t.id) ? [] : [{ id: 'open' as const, label: 'Notes and checklist', hint: t.notes || t.checklist.length ? 'Yes' : '' }]),
    ...(t.can_edit ? [{ id: 'delete' as const, label: 'Delete' }] : []),
  ];

  return (
    <div className={'tm-tasks' + (openTask || calendar ? ' tm-with-side' : '') + (openTask ? ' tm-with-panel' : '')}>
      <main className="tm-main">
        {outcome && <div role="status" className="tm-banner"><span>{outcome}</span><button type="button" className="tm-icon" aria-label="Dismiss" onClick={() => setOutcome('')}>×</button></div>}
        <div className="tm-head">
          <h1 className="tm-title">Tasks</h1>
          <div className="tm-head-actions">
            <span className="tm-saving" role="status">{store.saving ? 'Saving…' : ''}</span>
            <button type="button" className="tm-btn tm-quiet" onClick={find}>Find</button>
            <button type="button" className="tm-btn tm-quiet" onClick={() => setDialog('keys')}>Shortcuts</button>
            <button type="button" className="tm-btn tm-quiet" aria-pressed={calendar} onClick={() => setCalendar((x) => !x)}>Calendar</button>
          </div>
        </div>

        {!tasks ? <div className="tm-skeleton" aria-label="Loading">{[0, 1, 2, 3, 4].map((i) => <i key={i} />)}</div> : (
          <div className="tm-list">
            <section aria-label="My tasks" onFocus={() => setHeld((h) => h ?? lineIds.current)}>{lines.map(row)}</section>
            <button type="button" className="tm-more" onClick={() => newLine()}>New task</button>
            {others.length > 0 && <>{fold('others', 'For others', others.length)}{unfolded.others && <section aria-label="For others">{others.map(row)}</section>}</>}
            {done.length > 0 && <>{fold('done', 'Done', done.length)}{unfolded.done && <section aria-label="Done">
              {(unfolded.allDone ? done : done.slice(0, DONE_SHOWN)).map(row)}
              {!unfolded.allDone && done.length > DONE_SHOWN && <button type="button" className="tm-link" onClick={() => setUnfolded((x) => ({ ...x, allDone: true }))}>Show all {done.length}</button>}
            </section>}</>}
          </div>
        )}
      </main>

      {openTask ? <TaskPanel key={openTask.id} t={openTask} team={team} today={today} saving={store.saving} acts={acts}
        onChange={(c) => edit(openTask.id, c, !('title' in c || 'notes' in c || 'checklist' in c))} onStatus={(s) => setStatus(openTask, s)} onDelete={() => remove(openTask)} onClose={closePanel} />
        : calendar && <CalendarPanel linked={linked} err={calErr} events={week} today={today} onError={onError} onChanged={() => setCalN((n) => n + 1)} />}

      {menu && menuTask && (
        <Popover key={menu.kind + menu.id} anchor={menu.at} label={{ main: 'Options', due: 'Date', time: 'Time', priority: 'Priority', assign: 'Assign to' }[menu.kind]} onClose={() => setMenu(null)} back={back}>
          {menu.kind === 'main' && <Menu items={mainMenu(menuTask)} onPick={(k) => {
            if (k === 'open') { setMenu(null); setOpened(menuTask.id); }
            else if (k === 'delete') { const to = beside(menuTask.id); setMenu(null); remove(menuTask); if (to) want.current = { id: to }; }
            else setMenu({ ...menu, kind: k });
          }} />}
          {menu.kind === 'priority' && <Menu items={PRIORITIES.map((p, i) => ({ id: p, label: PRIORITY[p], hint: String(i + 1) }))} value={menuTask.priority} onPick={(priority) => picked({ priority })} />}
          {menu.kind === 'due' && <DuePicker due={menuTask.due} time={menuTask.due_time} today={today} onPick={(due, due_time) => picked({ due, due_time })} />}
          {menu.kind === 'time' && <TimePicker due={menuTask.due} time={menuTask.due_time} today={today} onPick={(due, due_time) => picked({ due, due_time })} />}
          {menu.kind === 'assign' && <Assign t={menuTask} team={team} onDone={(c) => change(menuTask, c)} />}
        </Popover>
      )}
      {dialog === 'keys' && <KeysDialog groups={KEYS} onClose={() => setDialog(null)} />}
      {dialog === 'find' && <Find tasks={tasks ?? []} today={today} onOpen={(id) => { setDialog(null); setOpened(id); }} onClose={() => setDialog(null)} actions={[
        ['New task', 'n', () => document.querySelector<HTMLElement>('.tm-more')?.click()], ['Undo', 'ctrl+z', store.undo], ['Keyboard shortcuts', '?', () => setDialog('keys')],
      ]} />}
    </div>
  );
}

/** The people of a task. They are saved when the picker closes, as one change. Nobody chosen: it is for oneself. */
function Assign({ t, team, onDone }: { t: Task; team: PageTools['team']; onDone: (c: Change) => void }) {
  const [v, setV] = useState({ everyone: t.everyone, assignees: t.assignees });
  const last = useRef({ v, onDone });
  useEffect(() => { last.current = { v, onDone }; });
  const [was] = useState(v);
  useEffect(() => () => {
    const { v: x, onDone: tell } = last.current;       // read as it closes
    if (x !== was) tell({ everyone: x.everyone, assignees: x.everyone ? [] : x.assignees.length ? x.assignees : [team.me] });
  }, [was, team.me]);
  return <PeoplePicker people={team.people} value={v.assignees} onChange={(assignees) => setV((x) => ({ ...x, assignees }))} all={{ on: v.everyone, set: (everyone) => setV((x) => ({ ...x, everyone })) }} />;
}

/** Find a task, or something to do, by typing a part of its name. */
function Find({ tasks, today, actions, onOpen, onClose }: { tasks: Task[]; today: string; actions: [string, string, () => void][]; onOpen: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const s = q.trim().toLowerCase();
  const found: { key: string; name: string; hint: ReactNode; run: () => void }[] = [
    ...(s ? tasks.filter((t) => t.title.toLowerCase().includes(s)).sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')).slice(0, 8)
      .map((t) => ({ key: t.id, name: t.title, hint: <small>{t.status === 'done' ? 'Done' : t.due && dueText(t.due, t.due_time, today)}</small>, run: () => onOpen(t.id) })) : []),
    ...actions.filter(([n]) => n.toLowerCase().includes(s)).map(([name, k, f]) => ({ key: name, name, hint: k && <Keys of={k} />, run: () => { onClose(); setTimeout(f); } })),
  ];
  const cur = Math.min(at, found.length - 1);
  return (
    <Dialog title="Find a task or an action" onClose={onClose}>
      <input autoFocus className="tm-input" role="combobox" aria-expanded="true" aria-controls="tm-found" aria-activedescendant={found[cur] ? `tm-found-${cur}` : undefined} aria-label="Find" placeholder="Type a task or an action" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          const n = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (n && found.length) { e.preventDefault(); setAt((cur + n + found.length) % found.length); } else if (e.key === 'Enter') { e.preventDefault(); found[cur]?.run(); }
        }} />
      <div id="tm-found" role="listbox" aria-label="Results" className="tm-options tm-found">
        {found.map((f, i) => <button key={f.key} id={`tm-found-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === cur} onPointerMove={() => setAt(i)} onClick={f.run}><span>{f.name}</span>{f.hint}</button>)}
        {!found.length && <p className="tm-hint">Nothing found.</p>}
      </div>
    </Dialog>
  );
}

function EventLink({ e, className, children }: { e: CalEvent; className?: string; children: ReactNode }) {
  return e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className={className} title={e.title}>{children}</a> : <span className={className} title={e.title}>{children}</span>;
}

function CalendarPanel({ linked, err, events, today, onError, onChanged }: {
  linked: boolean | null; err: string; events: CalEvent[]; today: string; onError: (e: unknown) => void; onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const run = (call: Promise<string>) => { setBusy(true); setNote(''); call.then((n) => { setNote(n); onChanged(); }).catch(onError).finally(() => setBusy(false)); };
  const days = Array.from({ length: 8 }, (_, i) => plus(today, i)).map((d) => [d, events.filter((e) => eventOn(e, d))] as const).filter(([, l]) => l.length);
  return (
    <aside className="tm-cal" aria-label="Google Calendar">
      <h2>Google Calendar</h2>
      {err ? <><p className="tm-err" role="alert">{err}</p><button type="button" className="tm-btn" onClick={onChanged}>Try again</button></>
        : linked === null ? <p className="tm-hint">Loading…</p> : !linked ? (
          <><p>Connect your calendar to see your week here and to get your dated tasks as events in it.</p><a className="tm-btn tm-dark" href={connectCalendarUrl}>Connect Google Calendar</a></>
        ) : (
          <>
            {days.map(([d, l]) => <div key={d} className="tm-calday"><h3>{d === today ? 'Today' : showDay(d)}</h3><ul>{l.map((e) => <li key={e.id}><small>{eventTime(e)}</small><EventLink e={e}>{e.title}</EventLink></li>)}</ul></div>)}
            {!days.length && <p className="tm-hint">No events in the next 7 days.</p>}
            <div className="tm-menu">
              <button type="button" className="tm-link" disabled={busy} onClick={() => run(teamApi.syncCalendar().then((r) => (r.failed ? `${r.failed} tasks could not be synced. Try again in a minute.` : 'Your tasks are up to date in your calendar.')))}>{busy ? 'Working…' : 'Sync now'}</button>
              <button type="button" className="tm-link" disabled={busy} onClick={() => { if (confirm('Disconnect your Google Calendar? Events already added stay in it.')) run(teamApi.disconnectCalendar().then(() => '')); }}>Disconnect</button>
            </div>
            <p role="status" className="tm-hint">{note}</p>
          </>
        )}
    </aside>
  );
}
