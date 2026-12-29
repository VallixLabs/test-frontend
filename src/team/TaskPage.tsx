import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { usePageMeta } from '../site/seo';
import { connectCalendarUrl, teamApi, type CalEvent, type Status, type Task, type TaskFields } from './api';
import { day, eventOn, eventTime, groupOf, GROUPS, iso, plus, showDay } from './days';
import { useTasks, type Change } from './store';
import { DuePicker, PRIORITIES, PRIORITY, QuickAdd, STATUS, STATUSES, TaskPanel, TaskRow, type QuickHandle, type RowActs } from './taskParts';
import { Dialog, errorText, Keys, KeysDialog, Menu, PeoplePicker, Popover, TeamPage, useEvery, useKeys, type PageTools } from './ui';

/**
 * The team's tasks, as a list, a board or a month. A task is for the people it is assigned to, or for all the team.
 * It is made for quick use: one line at the top adds a task (quick.ts reads the date, the priority and the people from
 * it), every change shows at once and is sent after (store.ts), a deleted task can be taken back, and everything can be
 * done from the keyboard (`?` lists the keys). The keys act on the row that has the focus.
 *
 * With Google Calendar connected, the backend keeps an event for each of a person's dated tasks in their calendar, and
 * this page shows the person's own events beside the tasks. The overview and the calendar panel are modules that can be
 * hidden; this browser remembers the choice.
 */
export default function TaskPage() {
  usePageMeta('/task');
  return <TeamPage path="/task">{(tools) => <Tasks key={tools.team.me} {...tools} />}</TeamPage>;
}

const VIEWS = { list: 'List', board: 'Board', month: 'Month' } as const;
type View = keyof typeof VIEWS;
type Prefs = { view: View; overview: boolean; calendar: boolean };
const PREFS = 'vallix.tasks.v2';
const RANK = { high: 0, medium: 1, low: 2 };
const DONE_SHOWN = 25;
const OUTCOME: Record<string, string> = {
  connected: 'Your Google Calendar is connected. Your dated tasks are being added to it.',
  other_account: 'Choose the Google account you are signed in with. The calendar was not connected.',
  failed: 'The calendar was not connected. Try again, and leave the calendar permission ticked.',
};
const KEYS: [string, [string[], string][]][] = [
  ['Anywhere', [[['n', 'c'], 'New task'], [['/'], 'Search'], [['ctrl+k'], 'Find a task or an action'], [['ctrl+z'], 'Undo'], [['v'], 'Next view'], [['i'], 'Only my tasks'], [['g d'], 'Go to the tracker'], [['?'], 'This list']]],
  ['On a task', [[['j', 'ArrowDown'], 'Next task'], [['k', 'ArrowUp'], 'Previous task'], [['x', ' '], 'Done, or not done'], [['Enter', 'e'], 'Open'], [['s'], 'Status'], [['p'], 'Priority'], [['d'], 'Due date'], [['a'], 'Assign'], [['1', '2', '3'], 'To do, In progress, Done'], [['Delete'], 'Delete']]],
  ['On the board and month', [[['ArrowLeft', 'ArrowRight'], 'Next column, or month'], [['shift+ArrowLeft', 'shift+ArrowRight'], 'Move the task to that column']]],
  ['In a new task', [[['Enter'], 'Add it, and write the next'], [['ctrl+Enter'], 'Add it and open it'], [['Escape'], 'Back to the tasks']]],
];

function loadPrefs(): Prefs {
  const p: Prefs = { view: 'list', overview: true, calendar: true };
  try {
    const s = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<Prefs>;
    if (s.view && Object.hasOwn(VIEWS, s.view)) p.view = s.view;
    if (typeof s.overview === 'boolean') p.overview = s.overview;
    if (typeof s.calendar === 'boolean') p.calendar = s.calendar;
  } catch { /* storage is a convenience */ }
  return p;
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`);
const allRows = () => [...document.querySelectorAll<HTMLElement>('[data-task]')];
type MenuKind = 'status' | 'priority' | 'due' | 'assign';

function Tasks({ team, onError, say }: PageTools) {
  const [params, setParams] = useSearchParams();
  const store = useTasks(team.me, onError, say);
  const { tasks, edit } = store;
  const [prefs, setPrefs] = useState(loadPrefs);
  const [who, setWho] = useState('');
  const [q, setQ] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ kind: MenuKind; id: string; at: HTMLElement } | null>(null);
  const [dialog, setDialog] = useState<'keys' | 'find' | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const [outcome, setOutcome] = useState(() => OUTCOME[params.get('calendar') ?? ''] ?? '');
  const [today, setToday] = useState(() => iso(new Date()));
  const [month, setMonth] = useState(() => today.slice(0, 8) + '01');
  const quick = useRef<QuickHandle>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => { if (params.has('calendar')) setParams({}, { replace: true }); }, [params, setParams]);
  useEffect(() => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* see loadPrefs */ } }, [prefs]);
  useEvery(20_000, () => setToday(iso(new Date())));
  const set = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));

  // ---- the person's own calendar: the week ahead, and the month on screen
  const grid = useMemo(() => { const first = plus(month, -((day(month).getDay() + 6) % 7)); return Array.from({ length: 42 }, (_, i) => plus(first, i)); }, [month]);
  const [linked, setLinked] = useState<boolean | null>(null);
  const [calErr, setCalErr] = useState('');
  const [week, setWeek] = useState<CalEvent[]>([]);
  const [monthly, setMonthly] = useState<CalEvent[]>([]);
  const [calN, setCalN] = useState(0);
  useEffect(() => {
    if (!prefs.calendar) return;
    let alive = true;
    teamApi.calendar(today, plus(today, 7)).then((r) => { if (alive) { setLinked(r.connected); setWeek(r.events); setCalErr(''); } })
      .catch((e) => { if (alive) setCalErr(errorText(e)); });
    return () => { alive = false; };
  }, [prefs.calendar, today, calN]);
  useEffect(() => {
    if (!prefs.calendar || prefs.view !== 'month' || !linked) return;
    let alive = true;
    teamApi.calendar(grid[0], grid[41]).then((r) => { if (alive) setMonthly(r.events); }).catch((e) => { if (alive) setCalErr(errorText(e)); });
    return () => { alive = false; };
  }, [prefs.calendar, prefs.view, linked, grid, calN]);

  // ---- what is shown
  const mine = useCallback((t: Task) => t.everyone || t.assignees.includes(team.me), [team.me]);
  const looking = useDeferredValue(q);                 // typing never waits for a long list
  const shown = useMemo(() => {
    const s = looking.trim().toLowerCase();
    return (tasks ?? [])
      .filter((t) => (!who || (who === 'made' ? t.created_by === team.me : who === 'mine' ? mine(t) : t.everyone || t.assignees.includes(who)))
        && (!s || t.title.toLowerCase().includes(s) || t.notes.toLowerCase().includes(s)))
      .sort((a, b) => (a.status === 'done' && b.status === 'done' ? b.updated_at.localeCompare(a.updated_at)
        : (a.due ?? '9').localeCompare(b.due ?? '9') || (a.due_time ?? '99').localeCompare(b.due_time ?? '99') || RANK[a.priority] - RANK[b.priority] || a.created_at.localeCompare(b.created_at)));
  }, [tasks, who, looking, team.me, mine]);
  const groups = useMemo(() => {
    const m = new Map(GROUPS.map((g) => [g, [] as Task[]]));
    for (const t of shown) m.get(groupOf(t, today))!.push(t);
    return m;
  }, [shown, today]);
  const counts = useMemo(() => {
    const open = (tasks ?? []).filter((t) => t.status !== 'done' && mine(t));
    return [['Overdue', open.filter((t) => t.due && t.due < today).length], ['Due today', open.filter((t) => t.due === today).length],
      ['Next 7 days', open.filter((t) => t.due && t.due > today && t.due <= plus(today, 7)).length], ['All open', open.length]] as [string, number][];
  }, [tasks, mine, today]);

  // ---- the focus stays with the work: on the task after it moved, or on its neighbour after it left the view
  const want = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!want.current) return;
    const row = rowOf(want.current);
    want.current = null;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  });
  const neighbour = (id: string) => { const l = allRows(), i = l.findIndex((r) => r.dataset.task === id); return (l[i + 1] ?? l[i - 1])?.dataset.task ?? null; };
  const focused = () => document.activeElement?.closest<HTMLElement>('[data-task]')?.dataset.task ?? null;

  const change = useCallback((t: Task, c: Change) => {
    if (!t.can_edit && Object.keys(c).some((k) => k !== 'status' && k !== 'checklist')) { say('Only the person who made this task can change that.'); return; }
    edit(t.id, c);
  }, [edit, say]);
  const setStatus = (t: Task, status: Status) => {
    if (t.status === status) return;
    if (focused() === t.id) want.current = prefs.view === 'list' && status === 'done' ? neighbour(t.id) : t.id;
    const back = edit(t.id, { status });
    if (status === 'done') say(`Done: ${t.title}`, back);
  };
  const remove = (t: Task) => {
    if (!t.can_edit) { say('Only the person who made this task can delete it.'); return; }
    want.current = neighbour(t.id);
    if (opened === t.id) setOpened(null);
    store.remove(t.id);
  };
  // One object for all rows that never changes, so a row is drawn again only when its own task changes.
  const does = { setStatus, open: (id: string) => setOpened(id), menu: (kind: MenuKind, id: string, at: HTMLElement) => setMenu({ kind, id, at }) };
  const latest = useRef(does);
  useLayoutEffect(() => { latest.current = does; });
  const [acts] = useState<RowActs>(() => ({
    toggle: (t) => latest.current.setStatus(t, t.status === 'done' ? 'todo' : 'done'),
    open: (t) => latest.current.open(t.id),
    menu: (kind, t, at) => latest.current.menu(kind, t.id, at),
  }));

  const addTask = (f: TaskFields, line: string, open: boolean) => {
    const id = store.add(f, () => quick.current?.back(line));
    if (open) setOpened(id);
  };
  const closePanel = () => { if (opened) { want.current = opened; setOpened(null); } };

  // ---- keys
  const step = (n: number) => {
    const l = allRows();
    if (!l.length) return;
    const row = document.activeElement?.closest<HTMLElement>('[data-task]') ?? (opened ? rowOf(opened) : null);
    const col = row?.closest('.tm-col'), here = col ? l.filter((r) => r.closest('.tm-col') === col) : l;
    const i = row ? here.indexOf(row) : -1, to = here[row ? Math.max(0, Math.min(here.length - 1, i + n)) : n > 0 ? 0 : here.length - 1];
    to.focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' });
    if (opened) setOpened(to.dataset.task!);
  };
  const side = (n: number, carry: boolean) => {
    if (prefs.view === 'month') { if (!carry) { const d = day(month); d.setMonth(d.getMonth() + n); setMonth(iso(d)); } return; }
    if (prefs.view !== 'board') return;
    const id = focused(), t = tasks?.find((x) => x.id === id);
    if (!t) { step(1); return; }
    if (carry) { const to = STATUSES[STATUSES.indexOf(t.status) + n]; if (to) setStatus(t, to); return; }
    const cols = [...document.querySelectorAll<HTMLElement>('.tm-col')], row = rowOf(t.id)!, at = cols.indexOf(row.closest<HTMLElement>('.tm-col')!);
    const i = [...cols[at].querySelectorAll('[data-task]')].indexOf(row);
    for (let c = at + n; cols[c]; c += n) {
      const l = cols[c].querySelectorAll<HTMLElement>('[data-task]');
      if (l.length) { l[Math.min(i, l.length - 1)].focus(); return; }
    }
  };
  /** A key that acts on the task with the focus, or else on the open one. */
  const on = (f: (t: Task, row: HTMLElement) => void) => () => {
    const id = focused() ?? opened, t = tasks?.find((x) => x.id === id);
    if (!t) { say('Choose a task first, with J and K or the arrow keys.'); return; }
    f(t, rowOf(t.id) ?? document.querySelector<HTMLElement>('.tm-panel')!);
  };
  const openMenu = (kind: MenuKind) => on((t, row) => {
    if (kind !== 'status' && !t.can_edit) { say('Only the person who made this task can change that.'); return; }
    setMenu({ kind, id: t.id, at: row.querySelector<HTMLElement>(`[data-menu="${kind}"]`) ?? row });
  });
  const nextView = () => { const l = Object.keys(VIEWS) as View[]; set({ view: l[(l.indexOf(prefs.view) + 1) % l.length] }); };
  const newTask = (preset: { due?: string | null; status?: Status } = {}) => quick.current?.focus(preset);
  const toggle = on((t) => acts.toggle(t)), open = on((t) => setOpened(t.id)), del = on(remove);
  useKeys({
    n: () => newTask(), c: () => newTask(), q: () => newTask(), '/': () => { search.current?.focus(); search.current?.select(); },
    '?': () => setDialog('keys'), 'ctrl+k': () => setDialog('find'), 'ctrl+z': store.undo, z: store.undo, v: nextView, i: () => setWho((w) => (w === 'mine' ? '' : 'mine')),
    j: () => step(1), k: () => step(-1), ArrowDown: () => step(1), ArrowUp: () => step(-1),
    ArrowLeft: () => side(-1, false), ArrowRight: () => side(1, false), 'shift+ArrowLeft': () => side(-1, true), 'shift+ArrowRight': () => side(1, true),
    x: toggle, ' ': toggle, Enter: open, e: open, Delete: del, Backspace: del,
    s: openMenu('status'), p: openMenu('priority'), d: openMenu('due'), a: openMenu('assign'),
    1: on((t) => setStatus(t, 'todo')), 2: on((t) => setStatus(t, 'doing')), 3: on((t) => setStatus(t, 'done')),
    'ctrl+Enter': closePanel,
    Escape: (e) => {
      const el = e.target as HTMLElement;
      if (el.matches('input, textarea, select')) {
        el.blur();
        if (el === search.current) { if (q) setQ(''); else allRows()[0]?.focus(); }
        else if (!el.closest('.tm-panel')) allRows()[0]?.focus({ preventScroll: true });
        else document.querySelector<HTMLElement>('.tm-panel')?.focus();
      } else if (opened) closePanel();
      else (document.activeElement as HTMLElement | null)?.blur();
    },
  });

  const openTask = opened ? tasks?.find((t) => t.id === opened) : undefined;
  const row = (t: Task, card = false) => <TaskRow key={t.id} t={t} people={team.people} today={today} open={t.id === opened} card={card} acts={acts} />;
  const doneList = (l: Task[], card = false) => (
    <>{(allDone ? l : l.slice(0, DONE_SHOWN)).map((t) => row(t, card))}{!allDone && l.length > DONE_SHOWN && <button type="button" className="tm-link" onClick={() => setAllDone(true)}>Show all {l.length}</button>}</>
  );
  const menuTask = menu && tasks?.find((t) => t.id === menu.id);
  const picked = (c: Change) => {
    const id = menu!.id, inRow = !!menu!.at.closest('[data-task]');
    setMenu(null);
    if (inRow) want.current = id; else menu!.at.focus();
    if (c.status) setStatus(menuTask!, c.status); else change(menuTask!, c);
  };
  const jump = (id: string) => { setDialog(null); setOpened(id); };

  return (
    <div className={'tm-tasks' + (openTask || prefs.calendar ? ' tm-with-side' : '') + (openTask ? ' tm-with-panel' : '')}>
      <main className="tm-main">
        {outcome && <div role="status" className="tm-banner"><span>{outcome}</span><button type="button" className="tm-icon" aria-label="Dismiss" onClick={() => setOutcome('')}>×</button></div>}
        <div className="tm-head">
          <h1 className="tm-title">Tasks</h1>
          {prefs.overview && <dl className="tm-counts" aria-label="Your open tasks">{counts.map(([k, n], i) => <div key={k} data-warn={(i === 0 && n > 0) || undefined}><dd>{tasks ? n : '–'}</dd><dt>{k}</dt></div>)}</dl>}
          <div className="tm-head-actions">
            <button type="button" className="tm-btn tm-quiet" onClick={() => setDialog('find')}>Find <Keys of="ctrl+k" /></button>
            <button type="button" className="tm-btn tm-quiet" onClick={() => setDialog('keys')}>Shortcuts <Keys of="?" /></button>
            <details className="tm-modules"><summary className="tm-btn tm-quiet">Modules</summary>
              <div className="tm-pop">
                <label className="tm-check"><input type="checkbox" checked={prefs.overview} onChange={(e) => set({ overview: e.target.checked })} /><span>Overview</span></label>
                <label className="tm-check"><input type="checkbox" checked={prefs.calendar} onChange={(e) => set({ calendar: e.target.checked })} /><span>Google Calendar</span></label>
              </div>
            </details>
          </div>
        </div>

        <QuickAdd ref={quick} team={team} today={today} onAdd={addTask} say={say} />

        <div className="tm-bar">
          <div role="group" aria-label="View" className="tm-seg">{(Object.keys(VIEWS) as View[]).map((v) => <button key={v} type="button" aria-pressed={prefs.view === v} onClick={() => set({ view: v })}>{VIEWS[v]}</button>)}</div>
          <select className="tm-input" aria-label="Whose tasks" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">All tasks I can see</option><option value="mine">Assigned to me</option><option value="made">Made by me</option>
            {team.people.filter((p) => p.email !== team.me).map((p) => <option key={p.email} value={p.email}>For {p.name || p.email}</option>)}
          </select>
          <input ref={search} type="search" className="tm-input tm-filter" placeholder="Search tasks" aria-label="Search tasks" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="tm-saving" role="status">{store.saving ? 'Saving…' : ''}</span>
        </div>

        {!tasks ? <div className="tm-skeleton" aria-label="Loading">{[0, 1, 2, 3, 4].map((i) => <i key={i} />)}</div> : prefs.view === 'board' ? (
          <div className="tm-board">
            {STATUSES.map((s) => <Column key={s} status={s} n={shown.filter((t) => t.status === s).length} onNew={() => newTask({ status: s })}
              onDrop={(id) => { const t = tasks.find((x) => x.id === id); if (t) setStatus(t, s); }}>
              {s === 'done' ? doneList(shown.filter((t) => t.status === s), true) : shown.filter((t) => t.status === s).map((t) => row(t, true))}
            </Column>)}
          </div>
        ) : prefs.view === 'list' ? (
          <div className="tm-list">
            {GROUPS.map((g) => {
              const l = groups.get(g)!, closed = g === 'Done' && !doneOpen && !looking;
              return l.length > 0 && (
                <section key={g} aria-label={g} data-late={g === 'Overdue' || undefined}>
                  <h2>{g === 'Done' ? <button type="button" aria-expanded={!closed} onClick={() => setDoneOpen((x) => !x)}>{closed ? '▸' : '▾'} Done</button> : g} <small>{l.length}</small></h2>
                  {!closed && (g === 'Done' ? doneList(l) : l.map((t) => row(t)))}
                </section>
              );
            })}
            {!shown.length && <p className="tm-hint tm-none">{tasks.length ? 'No task matches.' : <>No tasks yet. Press <Keys of="n" /> and write the first one.</>}</p>}
          </div>
        ) : (
          <Month month={month} grid={grid} today={today} tasks={shown} events={prefs.calendar && linked ? monthly : []} onMonth={setMonth} onOpen={setOpened} onNew={(due) => newTask({ due })} />
        )}
      </main>

      {openTask ? <TaskPanel key={openTask.id} t={openTask} team={team} today={today} saving={store.saving} acts={acts}
        onChange={(c) => edit(openTask.id, c, !('title' in c || 'notes' in c || 'checklist' in c))} onStatus={(s) => setStatus(openTask, s)} onDelete={() => remove(openTask)} onClose={closePanel} />
        : prefs.calendar && <CalendarPanel linked={linked} err={calErr} events={week} today={today} onError={onError} onChanged={() => setCalN((n) => n + 1)} />}

      {menu && menuTask && (
        <Popover key={menu.kind + menu.id} anchor={menu.at} label={{ status: 'Status', priority: 'Priority', due: 'Due date', assign: 'Assign to' }[menu.kind]} onClose={() => setMenu(null)}>
          {menu.kind === 'status' && <Menu items={STATUSES.map((s, i) => ({ id: s, label: STATUS[s], hint: String(i + 1) }))} value={menuTask.status} onPick={(status) => picked({ status })} />}
          {menu.kind === 'priority' && <Menu items={PRIORITIES.map((p, i) => ({ id: p, label: PRIORITY[p], hint: String(i + 1) }))} value={menuTask.priority} onPick={(priority) => picked({ priority })} />}
          {menu.kind === 'due' && <DuePicker due={menuTask.due} time={menuTask.due_time} today={today} onPick={(due, due_time) => picked({ due, due_time })} />}
          {menu.kind === 'assign' && <Assign t={menuTask} team={team} onDone={(c) => { if (c) change(menuTask, c); }} say={say} />}
        </Popover>
      )}
      {dialog === 'keys' && <KeysDialog groups={KEYS} onClose={() => setDialog(null)} />}
      {dialog === 'find' && <Find tasks={tasks ?? []} today={today} onOpen={jump} onClose={() => setDialog(null)} actions={[
        ['New task', 'n', () => newTask()], ['Show as a list', '', () => set({ view: 'list' })], ['Show as a board', '', () => set({ view: 'board' })], ['Show the month', '', () => set({ view: 'month' })],
        ['Only my tasks', 'i', () => setWho('mine')], ['All tasks', '', () => setWho('')], ['Undo', 'ctrl+z', store.undo], ['Keyboard shortcuts', '?', () => setDialog('keys')],
      ]} />}
    </div>
  );
}

/** The people of a task. They are saved when the picker closes, as one change. */
function Assign({ t, team, onDone, say }: { t: Task; team: PageTools['team']; onDone: (c: Change | null) => void; say: PageTools['say'] }) {
  const [v, setV] = useState({ everyone: t.everyone, assignees: t.assignees });
  const last = useRef({ v, onDone });
  useEffect(() => { last.current = { v, onDone }; });
  useEffect(() => () => {
    const { v: x, onDone: done } = last.current;       // read as it closes
    if (x.everyone || x.assignees.length) done({ everyone: x.everyone, assignees: x.everyone ? [] : x.assignees });
    else say('A task needs at least one person. It was not changed.');
  }, [say]);
  return <PeoplePicker people={team.people} value={v.assignees} onChange={(assignees) => setV((x) => ({ ...x, assignees }))} all={{ on: v.everyone, set: (everyone) => setV((x) => ({ ...x, everyone })) }} />;
}

function Column({ status, n, children, onDrop, onNew }: { status: Status; n: number; children: ReactNode; onDrop: (id: string) => void; onNew: () => void }) {
  const [over, setOver] = useState(false);
  return (
    <section aria-label={STATUS[status]} className="tm-col" data-over={over || undefined} onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDrop(e.dataTransfer.getData('text/plain')); }}>
      <h2>{STATUS[status]} <small>{n}</small></h2>
      {children}
      {status !== 'done' && <button type="button" className="tm-colnew" onClick={onNew}>+ New task</button>}
    </section>
  );
}

/** Find a task, or something to do, by typing a part of its name. */
function Find({ tasks, today, actions, onOpen, onClose }: { tasks: Task[]; today: string; actions: [string, string, () => void][]; onOpen: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const s = q.trim().toLowerCase();
  const found: { key: string; name: string; hint: ReactNode; run: () => void }[] = [
    ...(s ? tasks.filter((t) => t.title.toLowerCase().includes(s)).sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')).slice(0, 8)
      .map((t) => ({ key: t.id, name: t.title, hint: <small>{t.status === 'done' ? 'Done' : groupOf(t, today)}</small>, run: () => onOpen(t.id) })) : []),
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

function Month({ month, grid, today, tasks, events, onMonth, onOpen, onNew }: {
  month: string; grid: string[]; today: string; tasks: Task[]; events: CalEvent[]; onMonth: (m: string) => void; onOpen: (id: string) => void; onNew: (due: string) => void;
}) {
  const step = (n: number) => { const d = day(month); d.setMonth(d.getMonth() + n); onMonth(iso(d)); };
  const [pick, setPick] = useState(today);              // on a phone the day's tasks are listed under the month
  const of = (d: string): ReactNode => (
    <>
      {tasks.filter((t) => t.due === d).map((t) => <button key={t.id} type="button" className="tm-daytask" data-done={t.status === 'done' || undefined} title={t.title} onClick={() => onOpen(t.id)}>{t.due_time ? `${t.due_time} ` : ''}{t.title}</button>)}
      {events.filter((e) => eventOn(e, d)).map((e) => <EventLink key={e.id} e={e} className="tm-dayevent">{e.all_day ? '' : `${eventTime(e)} `}{e.title}</EventLink>)}
    </>
  );
  return (
    <section aria-label="Month" className="tm-month">
      <div className="tm-bar">
        <button type="button" className="tm-btn" aria-label="Previous month" onClick={() => step(-1)}>←</button>
        <h2 aria-live="polite">{day(month).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <button type="button" className="tm-btn" aria-label="Next month" onClick={() => step(1)}>→</button>
        <button type="button" className="tm-btn" onClick={() => { onMonth(today.slice(0, 8) + '01'); setPick(today); }}>Today</button>
      </div>
      <div className="tm-days">
        {grid.slice(0, 7).map((d) => <div key={d} className="tm-dow">{day(d).toLocaleDateString(undefined, { weekday: 'short' })}</div>)}
        {grid.map((d) => (
          <div key={d} className="tm-day" data-out={d.slice(0, 7) !== month.slice(0, 7) || undefined} data-today={d === today || undefined} data-pick={d === pick || undefined}>
            <button type="button" className="tm-daynum" aria-label={`New task on ${showDay(d)}`} onClick={() => { setPick(d); if (!matchMedia('(max-width: 760px)').matches) onNew(d); }}>{+d.slice(8)}</button>
            {of(d)}
          </div>
        ))}
      </div>
      <div className="tm-agenda"><h2>{showDay(pick)}</h2>{of(pick)}<button type="button" className="tm-btn" onClick={() => onNew(pick)}>New task on this day</button></div>
    </section>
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
