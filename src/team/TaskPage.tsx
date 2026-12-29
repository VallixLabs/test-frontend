import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { usePageMeta } from '../site/seo';
import { connectCalendarUrl, teamApi, type CalEvent, type People, type Priority, type Status, type Task, type TaskFields } from './api';
import { Avatar, Dialog, errorText, PeoplePicker, personName, TeamPage, useEvery } from './ui';

/**
 * The team's tasks, as a board, a list or a month. A task is for the people it is assigned to, or for all the team.
 * With Google Calendar connected, the backend keeps an event for each of a person's dated tasks in their calendar,
 * and this page shows the person's own events beside the tasks. The overview and the calendar panel are modules
 * that can be hidden; this browser remembers the choice.
 */
export default function TaskPage() {
  usePageMeta('/task');
  return <TeamPage path="/task">{(team, onError) => <Tasks team={team} onError={onError} />}</TeamPage>;
}

const STATUS: Record<Status, string> = { todo: 'To do', doing: 'In progress', done: 'Done' };
const STATUSES = Object.keys(STATUS) as Status[];
const PRIORITY: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const VIEWS = { board: 'Board', list: 'List', month: 'Month' } as const;
type View = keyof typeof VIEWS;
type Prefs = { view: View; overview: boolean; calendar: boolean };
const PREFS = 'vallix.tasks.v1';
const OUTCOME: Record<string, string> = {
  connected: 'Your Google Calendar is connected. Your dated tasks are being added to it.',
  other_account: 'Choose the Google account you are signed in with. The calendar was not connected.',
  failed: 'The calendar was not connected. Try again, and leave the calendar permission ticked.',
};

// ---- days, as local YYYY-MM-DD strings (they compare in order)
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (s: string) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const plus = (s: string, n: number) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
const showDay = (s: string) => day(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const dueText = (t: Task, today: string) => {
  const d = t.due!;
  return (d === today ? 'Today' : d === plus(today, 1) ? 'Tomorrow' : d === plus(today, -1) ? 'Yesterday' : showDay(d)) + (t.due_time ? `, ${t.due_time}` : '');
};
/** The days an event covers (Google's end day of an all-day event is the day after it). */
const eventDays = (e: CalEvent): [string, string] => (e.all_day ? [e.start, plus(e.end, -1)] : [iso(new Date(e.start)), iso(new Date(e.end))]);
const eventOn = (e: CalEvent, d: string) => { const [a, b] = eventDays(e); return a <= d && d <= (b < a ? a : b); };
const eventTime = (e: CalEvent) => (e.all_day ? 'All day' : new Date(e.start).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));

function loadPrefs(): Prefs {
  const p: Prefs = { view: 'board', overview: true, calendar: true };
  try {
    const s = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<Prefs>;
    if (s.view && Object.hasOwn(VIEWS, s.view)) p.view = s.view;
    if (typeof s.overview === 'boolean') p.overview = s.overview;
    if (typeof s.calendar === 'boolean') p.calendar = s.calendar;
  } catch { /* storage is a convenience */ }
  return p;
}

function Tasks({ team, onError }: { team: People; onError: (e: unknown) => void }) {
  const [params, setParams] = useSearchParams();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [who, setWho] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Task | { due: string | null } | null>(null);
  const [outcome, setOutcome] = useState(() => OUTCOME[params.get('calendar') ?? ''] ?? '');
  const [today, setToday] = useState(() => iso(new Date()));
  const [month, setMonth] = useState(() => today.slice(0, 8) + '01');

  useEffect(() => { if (params.has('calendar')) setParams({}, { replace: true }); }, [params, setParams]);
  useEffect(() => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* see loadPrefs */ } }, [prefs]);

  const changes = useRef(0);        // a reading that began before a change is dropped
  const load = useCallback(() => {
    const n = changes.current;
    teamApi.tasks().then((l) => { if (n === changes.current) setTasks(l); }).catch(onError);
  }, [onError]);
  useEffect(load, [load]);
  useEvery(20_000, () => { load(); setToday(iso(new Date())); });

  const put = (t: Task) => { changes.current++; setTasks((l) => (l?.some((x) => x.id === t.id) ? l.map((x) => (x.id === t.id ? t : x)) : [...(l ?? []), t])); };
  const move = (t: Task, status: Status) => {
    if (t.status === status) return;
    put({ ...t, status });
    teamApi.editTask(t.id, { status }).then(put).catch((e) => { changes.current++; onError(e); load(); });
  };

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

  const mine = useCallback((t: Task) => t.everyone || t.assignees.includes(team.me), [team.me]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (tasks ?? [])
      .filter((t) => (!who || (who === 'made' ? t.created_by === team.me : who === 'mine' ? mine(t) : t.everyone || t.assignees.includes(who)))
        && (!s || t.title.toLowerCase().includes(s) || t.notes.toLowerCase().includes(s)))
      .sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9') || (a.due_time ?? '').localeCompare(b.due_time ?? '') || RANK[a.priority] - RANK[b.priority]);
  }, [tasks, who, q, team.me, mine]);

  const open = (tasks ?? []).filter((t) => t.status !== 'done' && mine(t));
  const tiles: [string, number, boolean?][] = [
    ['Overdue', open.filter((t) => t.due && t.due < today).length, true],
    ['Due today', open.filter((t) => t.due === today).length],
    ['Next 7 days', open.filter((t) => t.due && t.due > today && t.due <= plus(today, 7)).length],
    ['All open', open.length],
  ];
  const card = (t: Task) => <Card key={t.id} t={t} team={team} today={today} onOpen={() => setEdit(t)} onMove={(s) => move(t, s)} />;
  const set = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));

  return (
    <div className={'tm-tasks' + (prefs.calendar ? ' tm-with-cal' : '')}>
      <main className="tm-main">
        {outcome && <div role="status" className="tm-banner"><span>{outcome}</span><button type="button" className="tm-icon" aria-label="Dismiss" onClick={() => setOutcome('')}>×</button></div>}
        <div className="tm-head">
          <h1 className="tm-title">Tasks</h1>
          <div className="tm-head-actions">
            <details className="tm-modules"><summary className="tm-btn">Modules</summary>
              <div className="tm-pop">
                <label className="tm-check"><input type="checkbox" checked={prefs.overview} onChange={(e) => set({ overview: e.target.checked })} /><span>Overview</span></label>
                <label className="tm-check"><input type="checkbox" checked={prefs.calendar} onChange={(e) => set({ calendar: e.target.checked })} /><span>Google Calendar</span></label>
              </div>
            </details>
            <button type="button" className="tm-btn tm-dark" onClick={() => setEdit({ due: null })}>New task</button>
          </div>
        </div>
        {prefs.overview && <dl className="tm-tiles" aria-label="Your open tasks">{tiles.map(([k, n, warn]) => <div key={k} data-warn={(warn && n > 0) || undefined}><dt>{k}</dt><dd>{tasks ? n : '–'}</dd></div>)}</dl>}
        <div className="tm-bar">
          <div role="group" aria-label="View" className="tm-seg">{(Object.keys(VIEWS) as View[]).map((v) => <button key={v} type="button" aria-pressed={prefs.view === v} onClick={() => set({ view: v })}>{VIEWS[v]}</button>)}</div>
          <select className="tm-input" aria-label="Whose tasks" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">All tasks I can see</option><option value="mine">Assigned to me</option><option value="made">Made by me</option>
            {team.people.filter((p) => p.email !== team.me).map((p) => <option key={p.email} value={p.email}>For {p.name || p.email}</option>)}
          </select>
          <input type="search" className="tm-input tm-filter" placeholder="Search tasks" aria-label="Search tasks" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>

        {!tasks ? <p className="tm-hint">Loading…</p> : prefs.view === 'board' ? (
          <div className="tm-board">
            {STATUSES.map((s) => {
              const l = shown.filter((t) => t.status === s);
              return (
                <section key={s} aria-label={STATUS[s]} className="tm-col" onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); const t = tasks.find((x) => x.id === e.dataTransfer.getData('text/plain')); if (t) move(t, s); }}>
                  <h2>{STATUS[s]} <small>{l.length}</small></h2>{l.map(card)}{!l.length && <p className="tm-hint">Nothing here.</p>}
                </section>
              );
            })}
          </div>
        ) : prefs.view === 'list' ? (
          <div className="tm-list">{shown.map(card)}{!shown.length && <p className="tm-hint">{tasks.length ? 'No task matches.' : 'No tasks yet.'}</p>}</div>
        ) : (
          <Month month={month} grid={grid} today={today} tasks={shown} events={prefs.calendar && linked ? monthly : []} onMonth={setMonth} onOpen={setEdit} onNew={(due) => setEdit({ due })} />
        )}
      </main>
      {prefs.calendar && <CalendarPanel linked={linked} err={calErr} events={week} today={today} onError={onError} onChanged={() => setCalN((n) => n + 1)} />}
      {edit && <TaskDialog task={'id' in edit ? edit : null} due={edit.due} team={team} onClose={() => setEdit(null)}
        onSaved={(t) => { put(t); setEdit(null); }} onDeleted={(id) => { changes.current++; setTasks((l) => l && l.filter((t) => t.id !== id)); setEdit(null); }} />}
    </div>
  );
}

function Card({ t, team, today, onOpen, onMove }: { t: Task; team: People; today: string; onOpen: () => void; onMove: (s: Status) => void }) {
  const done = t.checklist.filter((c) => c.done).length;
  return (
    <article className="tm-card" data-done={t.status === 'done' || undefined} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; }}>
      <button type="button" className="tm-card-title" onClick={onOpen}>{t.title}</button>
      <div className="tm-card-meta">
        <span className="tm-chip" data-color={{ high: 'red', medium: 'yellow', low: 'grey' }[t.priority]}>{PRIORITY[t.priority]}</span>
        {t.due && <span className={t.due < today && t.status !== 'done' ? 'tm-red' : undefined}>{dueText(t, today)}</span>}
        {t.checklist.length > 0 && <span>{done} of {t.checklist.length} done</span>}
        <span className="tm-avatars">{t.everyone ? <span className="tm-avatar tm-avatar-all" title="All team">All</span> : t.assignees.slice(0, 4).map((e) => <Avatar key={e} email={e} people={team.people} />)}{t.assignees.length > 4 && <small>+{t.assignees.length - 4}</small>}</span>
        <select className="tm-pill" data-color={{ todo: 'grey', doing: 'blue', done: 'green' }[t.status]} aria-label={`Status of ${t.title}`} value={t.status} onChange={(e) => onMove(e.target.value as Status)}>
          {STATUSES.map((s) => <option key={s} value={s}>{STATUS[s]}</option>)}
        </select>
      </div>
    </article>
  );
}

function Month({ month, grid, today, tasks, events, onMonth, onOpen, onNew }: {
  month: string; grid: string[]; today: string; tasks: Task[]; events: CalEvent[]; onMonth: (m: string) => void; onOpen: (t: Task) => void; onNew: (due: string) => void;
}) {
  const step = (n: number) => { const d = day(month); d.setMonth(d.getMonth() + n); onMonth(iso(d)); };
  return (
    <section aria-label="Month" className="tm-month">
      <div className="tm-bar">
        <button type="button" className="tm-btn" aria-label="Previous month" onClick={() => step(-1)}>←</button>
        <h2 aria-live="polite">{day(month).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <button type="button" className="tm-btn" aria-label="Next month" onClick={() => step(1)}>→</button>
        <button type="button" className="tm-btn" onClick={() => onMonth(today.slice(0, 8) + '01')}>Today</button>
      </div>
      <div className="tm-days">
        {grid.slice(0, 7).map((d) => <div key={d} className="tm-dow">{day(d).toLocaleDateString(undefined, { weekday: 'short' })}</div>)}
        {grid.map((d) => (
          <div key={d} className="tm-day" data-out={d.slice(0, 7) !== month.slice(0, 7) || undefined} data-today={d === today || undefined}>
            <button type="button" className="tm-daynum" aria-label={`New task on ${showDay(d)}`} onClick={() => onNew(d)}>{+d.slice(8)}</button>
            {tasks.filter((t) => t.due === d).map((t) => <button key={t.id} type="button" className="tm-daytask" data-done={t.status === 'done' || undefined} title={t.title} onClick={() => onOpen(t)}>{t.due_time ? `${t.due_time} ` : ''}{t.title}</button>)}
            {events.filter((e) => eventOn(e, d)).map((e) => <EventLink key={e.id} e={e} className="tm-dayevent">{e.all_day ? '' : `${eventTime(e)} `}{e.title}</EventLink>)}
          </div>
        ))}
      </div>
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

function TaskDialog({ task, due, team, onClose, onSaved, onDeleted }: {
  task: Task | null; due: string | null; team: People; onClose: () => void; onSaved: (t: Task) => void; onDeleted: (id: string) => void;
}) {
  const [f, setF] = useState<TaskFields>(() => task ? {
    title: task.title, notes: task.notes, status: task.status, priority: task.priority, due: task.due, due_time: task.due_time, tz: task.tz,
    checklist: task.checklist, everyone: task.everyone, assignees: task.assignees,
  } : { title: '', notes: '', status: 'todo', priority: 'medium', due, due_time: null, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', checklist: [], everyone: false, assignees: [] });
  const [item, setItem] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const locked = !!task && !task.can_edit;          // an assignee changes the status and the checklist only
  const set = (p: Partial<TaskFields>) => setF((x) => ({ ...x, ...p }));
  const addItem = () => { if (item.trim()) { set({ checklist: [...f.checklist, { text: item.trim(), done: false }] }); setItem(''); } };
  const run = (call: Promise<void>) => { setBusy(true); setErr(''); call.catch((e) => { setErr(errorText(e)); setBusy(false); }); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!f.everyone && !f.assignees.length) { setErr('Choose who the task is for.'); return; }
    const checklist = [...f.checklist, ...(item.trim() ? [{ text: item.trim(), done: false }] : [])].filter((c) => c.text.trim());
    const all = { ...f, checklist };
    run((task ? teamApi.editTask(task.id, locked ? { status: f.status, checklist } : all) : teamApi.createTask(all)).then(onSaved));
  };
  return (
    <Dialog title={task ? 'Task' : 'New task'} onClose={onClose} wide>
      <form className="tm-form" onSubmit={submit}>
        <div className="tm-cols">
          <div className="tm-form">
            <label className="tm-field"><span>Title</span><input autoFocus={!task} className="tm-input" required maxLength={300} disabled={locked} value={f.title} onChange={(e) => set({ title: e.target.value })} /></label>
            <label className="tm-field"><span>Notes</span><textarea className="tm-input" rows={4} maxLength={5000} disabled={locked} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
            <div className="tm-two">
              <label className="tm-field"><span>Status</span><select className="tm-input" value={f.status} onChange={(e) => set({ status: e.target.value as Status })}>{STATUSES.map((s) => <option key={s} value={s}>{STATUS[s]}</option>)}</select></label>
              <label className="tm-field"><span>Priority</span><select className="tm-input" disabled={locked} value={f.priority} onChange={(e) => set({ priority: e.target.value as Priority })}>{(Object.keys(PRIORITY) as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY[p]}</option>)}</select></label>
              <label className="tm-field"><span>Due date</span><input type="date" className="tm-input" max="2200-12-31" disabled={locked} value={f.due ?? ''} onChange={(e) => set({ due: e.target.value || null, ...(e.target.value ? {} : { due_time: null }) })} /></label>
              <label className="tm-field"><span>Time (optional)</span><input type="time" className="tm-input" disabled={locked || !f.due} value={f.due_time ?? ''} onChange={(e) => set({ due_time: e.target.value.slice(0, 5) || null })} /></label>
            </div>
            {f.due_time && <p className="tm-hint">Time zone: {f.tz}</p>}
            <fieldset className="tm-field"><legend>Checklist</legend>
              {f.checklist.map((c, i) => (
                <div key={i} className="tm-optrow">
                  <input type="checkbox" className="tm-box" aria-label={`Done: ${c.text}`} checked={c.done} onChange={(e) => set({ checklist: f.checklist.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)) })} />
                  <input className="tm-input" aria-label={`Item ${i + 1}`} maxLength={300} value={c.text} onChange={(e) => set({ checklist: f.checklist.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
                  <button type="button" className="tm-icon" aria-label={`Remove ${c.text}`} onClick={() => set({ checklist: f.checklist.filter((_, j) => j !== i) })}>×</button>
                </div>
              ))}
              {f.checklist.length < 50 && <div className="tm-optrow"><input className="tm-input" placeholder="Add an item" aria-label="New checklist item" maxLength={300} value={item} onChange={(e) => setItem(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addItem(); } }} />
                <button type="button" className="tm-btn" disabled={!item.trim()} onClick={addItem}>Add</button></div>}
            </fieldset>
          </div>
          <div className="tm-field"><span>Assign to</span>
            {locked ? <ul className="tm-names">{task!.everyone ? <li>All team</li> : task!.assignees.map((e) => <li key={e}>{personName(team.people, e)}</li>)}</ul>
              : <PeoplePicker people={team.people} value={f.assignees} onChange={(assignees) => set({ assignees })} all={{ on: f.everyone, set: (everyone) => set({ everyone }) }} />}
            {task && <p className="tm-hint">Made by {task.created_by === team.me ? 'you' : personName(team.people, task.created_by)}.{locked && ' You can change the status and the checklist.'}</p>}
          </div>
        </div>
        {err && <p role="alert" className="tm-err">{err}</p>}
        <div className="tm-actions">
          {task?.can_edit && <button type="button" className="tm-btn tm-danger tm-left" disabled={busy} onClick={() => { if (confirm('Delete this task for everyone?')) run(teamApi.deleteTask(task.id).then(() => onDeleted(task.id))); }}>Delete</button>}
          <button type="button" className="tm-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn tm-dark" disabled={busy || !f.title.trim()}>{task ? 'Save' : 'Add task'}</button>
        </div>
      </form>
    </Dialog>
  );
}
