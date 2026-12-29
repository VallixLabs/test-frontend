import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';

import type { Check, People, Person, Priority, Status, Task, TaskFields } from './api';
import { dueText, nextMonday, plus, showDay } from './days';
import { handleOf, isAll, readLine } from './quick';
import type { Change } from './store';
import { Avatar, Menu, PeoplePicker, personName, Popover, type Say } from './ui';

/** The parts of the task page: the line that adds a task, one task as a row or a card, the open task, the date picker. */

export const STATUS: Record<Status, string> = { todo: 'To do', doing: 'In progress', done: 'Done' };
export const STATUSES = Object.keys(STATUS) as Status[];
export const PRIORITY: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
export const PRIORITIES = Object.keys(PRIORITY) as Priority[];
const STATUS_COLOR = { todo: 'grey', doing: 'blue', done: 'green' }, PRIORITY_COLOR = { high: 'red', medium: 'yellow', low: 'grey' };
const nowTime = () => new Date().toTimeString().slice(0, 5);
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function Faces({ everyone, assignees, people, max = 3 }: { everyone: boolean; assignees: string[]; people: Person[]; max?: number }) {
  if (everyone) return <span className="tm-avatar tm-avatar-all" title="All team">All</span>;
  return <>{assignees.slice(0, max).map((e) => <Avatar key={e} email={e} people={people} />)}{assignees.length > max && <small>+{assignees.length - max}</small>}</>;
}

// ------------------------------------------------------------------ the line that adds a task
export type QuickHandle = { focus: (preset?: { due?: string | null; status?: Status }) => void; back: (line: string) => void };
type Hand = { due: string | null; due_time: string | null; priority: Priority | null; status: Status };
const HAND: Hand = { due: null, due_time: null, priority: null, status: 'todo' };

/** One line is enough. Under it: what was read from the line, which can also be chosen by hand. */
export function QuickAdd({ ref, team, today, onAdd, say }: { ref: Ref<QuickHandle>; team: People; today: string; onAdd: (f: TaskFields, line: string, open: boolean) => void; say: Say }) {
  const [line, setLine] = useState('');
  const [ignore, setIgnore] = useState<ReadonlySet<string>>(new Set());
  const [hand, setHand] = useState<Hand>(HAND);
  const [who, setWho] = useState({ everyone: false, assignees: [team.me] });
  const [menu, setMenu] = useState<{ kind: 'due' | 'priority' | 'who'; at: HTMLElement } | null>(null);
  const [active, setActive] = useState(false);
  const [at, setAt] = useState<number | null>(null);    // the suggestion chosen; null: suggestions closed with Escape
  const input = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);

  useImperativeHandle(ref, () => ({
    focus: (preset) => { if (preset) setHand((h) => ({ ...h, ...preset })); input.current?.focus(); input.current?.scrollIntoView({ block: 'nearest' }); },
    back: (l) => { setLine((x) => x || l); input.current?.focus(); },
  }), []);

  const read = readLine(line, today, nowTime(), team.people, team.me, ignore);
  const due = read.date?.due ?? hand.due, due_time = read.time?.due_time ?? (due ? hand.due_time : null), priority = read.priority?.priority ?? hand.priority;
  const named = read.everyone || read.assignees.length > 0;
  const everyone = named ? read.everyone : who.everyone, assignees = named ? read.assignees : who.assignees;

  // ---- @ and the start of a name
  const word = /(?:^|\s)@([^\s@]*)$/.exec(line.slice(0, caret))?.[1];
  const options = word === undefined || at === null ? [] : [
    ...('all team'.startsWith(word.toLowerCase()) || isAll(word) ? [{ id: 'all', name: 'All team', email: '' }] : []),
    ...team.people.filter((p) => { const w = word.toLowerCase(); return handleOf(p, team.people).startsWith(w) || p.name.toLowerCase().split(/\s+/).some((n) => n.startsWith(w)); })
      .map((p) => ({ id: handleOf(p, team.people), name: p.name || p.email, email: p.email })),
  ].slice(0, 6);
  const cur = Math.min(at ?? 0, options.length - 1);
  const complete = (id: string) => {
    const start = caret - word!.length, rest = line.slice(caret).replace(/^\s*/, '');
    setLine(`${line.slice(0, start)}${id} ${rest}`);
    const to = start + id.length + 1;
    setCaret(to);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(to, to); });
  };

  const add = (open: boolean) => {
    if (!line.trim()) return;
    if (!read.title) { say('Write what the task is, not only when or for whom.'); return; }
    if (read.title.length > 300) { say('A title can have at most 300 characters. Put the rest in the notes.'); return; }
    if (!everyone && !assignees.length) { say('Choose who the task is for.'); return; }
    onAdd({ title: read.title, notes: '', status: hand.status, priority: priority ?? 'medium', due, due_time, tz: zone(), checklist: [], everyone, assignees: everyone ? [] : assignees }, line, open);
    setLine(''); setIgnore(new Set()); setHand(HAND); setCaret(0);
  };
  const key = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const n = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (options.length && n) { e.preventDefault(); setAt((cur + n + options.length) % options.length); }
    else if (options.length && (e.key === 'Tab' || (e.key === 'Enter' && !isAll(word!) && options[cur].id !== word)) && !e.shiftKey) { e.preventDefault(); complete(options[cur].id); }
    else if (options.length && e.key === 'Escape') { e.preventDefault(); setAt(null); }
    else if (e.key === 'Enter') { e.preventDefault(); add(e.ctrlKey || e.metaKey); }
  };
  const drop = (...w: (string | undefined)[]) => { setIgnore((s) => new Set([...s, ...w.filter((x) => x !== undefined).map((x) => x.toLowerCase())])); input.current?.focus(); };
  const pick = (kind: 'due' | 'priority' | 'who') => (e: { currentTarget: HTMLElement }) => setMenu(menu?.kind === kind ? null : { kind, at: e.currentTarget });
  const busy = active || !!line || !!menu || hand !== HAND;

  return (
    <div className="tm-quick" data-active={busy || undefined} onFocus={() => setActive(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setActive(false); }}>
      <div className="tm-quick-line">
        <span aria-hidden="true">+</span>
        <input ref={input} aria-label="New task" placeholder="New task. Try: Send the deck fri 3pm p1 @name" maxLength={600} value={line} autoComplete="off" enterKeyHint="done"
          role="combobox" aria-expanded={options.length > 0} aria-controls="tm-names" aria-activedescendant={options.length ? `tm-name-${cur}` : undefined}
          onChange={(e) => { setLine(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); setAt(0); if (!e.target.value) setIgnore(new Set()); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)} onKeyDown={key} />
        <button type="button" className="tm-btn tm-dark" disabled={!line.trim()} onClick={() => { add(false); input.current?.focus(); }}>Add</button>
        {options.length > 0 && active && (
          <div id="tm-names" role="listbox" aria-label="People" className="tm-options tm-names-pop">
            {options.map((o, i) => <button key={o.id} id={`tm-name-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === cur} onPointerDown={(e) => { e.preventDefault(); complete(o.id); }}><span>{o.name}</span><small>{o.email}</small></button>)}
          </div>
        )}
      </div>
      {busy && (
        <div className="tm-quick-set">
          <span className="tm-set" data-read={!!(read.date || read.time) || undefined}>
            <button type="button" aria-haspopup="dialog" onClick={pick('due')}>{due ? dueText(due, due_time, today) : 'No date'}</button>
            {due && <button type="button" className="tm-icon" aria-label="Remove the date" onClick={() => { if (read.date || read.time) drop(read.date?.words, read.time?.words); setHand((h) => ({ ...h, due: null, due_time: null })); }}>×</button>}
          </span>
          <span className="tm-set" data-read={!!read.priority || undefined}>
            <button type="button" aria-haspopup="dialog" onClick={pick('priority')}>{priority ? `${PRIORITY[priority]} priority` : 'Priority'}</button>
            {priority && <button type="button" className="tm-icon" aria-label="Remove the priority" onClick={() => { if (read.priority) drop(read.priority.words); setHand((h) => ({ ...h, priority: null })); }}>×</button>}
          </span>
          <span className="tm-set" data-read={named || undefined}>
            <button type="button" aria-haspopup="dialog" aria-label={`Assign to: ${everyone ? 'All team' : assignees.map((a) => personName(team.people, a)).join(', ') || 'nobody'}`} onClick={pick('who')}>For {everyone || assignees.length ? <span className="tm-avatars"><Faces everyone={everyone} assignees={assignees} people={team.people} /></span> : 'nobody yet'}{!everyone && assignees.length === 1 && <> {assignees[0] === team.me ? 'me' : personName(team.people, assignees[0])}</>}</button>
          </span>
          {hand.status !== 'todo' && <span className="tm-set"><button type="button" onClick={() => setHand((h) => ({ ...h, status: 'todo' }))} aria-label={`Status ${STATUS[hand.status]}, set back to To do`}>{STATUS[hand.status]} ×</button></span>}
        </div>
      )}
      {menu && (
        <Popover key={menu.kind} anchor={menu.at} label={{ due: 'Due date', priority: 'Priority', who: 'Assign to' }[menu.kind]} onClose={() => setMenu(null)}>
          {menu.kind === 'due' && <DuePicker due={due} time={due_time} today={today} onPick={(d, t) => { if (read.date || read.time) drop(read.date?.words, read.time?.words); setHand((h) => ({ ...h, due: d, due_time: t })); setMenu(null); input.current?.focus(); }} />}
          {menu.kind === 'priority' && <Menu items={PRIORITIES.map((p, i) => ({ id: p, label: PRIORITY[p], hint: String(i + 1) }))} value={priority ?? undefined} onPick={(p) => { if (read.priority) drop(read.priority.words); setHand((h) => ({ ...h, priority: p })); setMenu(null); input.current?.focus(); }} />}
          {menu.kind === 'who' && (named ? <p className="tm-hint">The names after @ in the line decide who the task is for. Remove them to choose here.</p>
            : <PeoplePicker people={team.people} value={who.assignees} onChange={(a) => setWho((w) => ({ ...w, assignees: a }))} all={{ on: who.everyone, set: (e) => setWho((w) => ({ ...w, everyone: e })) }} />)}
        </Popover>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ dates
/** Type a day ("fri 3pm", "12 jan"), take a usual one, or use the browser's calendar. */
export function DuePicker({ due, time, today, onPick }: { due: string | null; time: string | null; today: string; onPick: (due: string | null, time: string | null) => void }) {
  const [said, setSaid] = useState('');
  const [d, setD] = useState(due ?? '');
  const [t, setT] = useState(time ?? '');
  const read = said.trim() ? readLine(said, today, nowTime(), [], '') : null;
  const usual: [string, string][] = [['Today', today], ['Tomorrow', plus(today, 1)], ['Next Monday', nextMonday(today)], ['In a week', plus(today, 7)]];
  return (
    <div className="tm-form">
      <input className="tm-input" aria-label="Type a date" placeholder="Type a date, like fri 3pm" value={said} maxLength={60} onChange={(e) => setSaid(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (read?.date) onPick(read.date.due, read.time?.due_time ?? time); } }} />
      {read && <p className="tm-hint" role="status">{read.date ? `${dueText(read.date.due, read.time?.due_time ?? time, today)}. Press Enter.` : 'This is not a date yet.'}</p>}
      {!read && <div className="tm-options">
        {usual.map(([n, v]) => <button key={n} type="button" onClick={() => onPick(v, time)}><span>{n}</span><small>{showDay(v)}</small></button>)}
        {due && <button type="button" onClick={() => onPick(null, null)}><span>No date</span></button>}
      </div>}
      <div className="tm-two">
        <label className="tm-field"><span>Date</span><input type="date" className="tm-input" max="2200-12-31" value={d} onChange={(e) => setD(e.target.value)} /></label>
        <label className="tm-field"><span>Time</span><input type="time" className="tm-input" value={t} disabled={!d} onChange={(e) => setT(e.target.value.slice(0, 5))} /></label>
      </div>
      <div className="tm-actions"><button type="button" className="tm-btn tm-dark" disabled={!d || (d === due && t === (time ?? ''))} onClick={() => onPick(d, t || null)}>Set</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ one task
export type RowActs = { toggle: (t: Task) => void; open: (t: Task) => void; menu: (kind: 'status' | 'priority' | 'due' | 'assign', t: Task, at: HTMLElement) => void };

/** A task in the list or, as a card, on the board. The row itself takes the focus: the page's keys act on it. */
export const TaskRow = memo(function TaskRow({ t, people, today, open, card, acts }: { t: Task; people: Person[]; today: string; open: boolean; card: boolean; acts: RowActs }) {
  const done = t.status === 'done', checks = t.checklist.filter((c) => c.done).length;
  return (
    <article className={card ? 'tm-task tm-card' : 'tm-task'} data-task={t.id} data-done={done || undefined} data-open={open || undefined} tabIndex={0} aria-label={`${t.title}, ${STATUS[t.status]}`}
      draggable={card} onDragStart={card ? (e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; } : undefined}
      onClick={(e) => { if (!(e.target as HTMLElement).closest('button, input') && !getSelection()?.toString()) acts.open(t); }}>
      <input type="checkbox" className="tm-tick" tabIndex={-1} checked={done} aria-label={`Done: ${t.title}`} onChange={() => acts.toggle(t)} />
      <button type="button" className="tm-task-title" tabIndex={-1} onClick={() => acts.open(t)}>{t.title}</button>
      <div className="tm-task-meta">
        {t.checklist.length > 0 && <small>{checks}/{t.checklist.length}</small>}
        {t.notes && <small title={t.notes.slice(0, 300)}>Notes</small>}
        <button type="button" tabIndex={-1} data-menu="status" className="tm-chip" data-color={STATUS_COLOR[t.status]} data-soft={t.status !== 'doing' || undefined} aria-label={`Status: ${STATUS[t.status]}`} onClick={(e) => acts.menu('status', t, e.currentTarget)}>{STATUS[t.status]}</button>
        <button type="button" tabIndex={-1} data-menu="priority" className="tm-chip" data-color={PRIORITY_COLOR[t.priority]} data-soft={t.priority === 'medium' || undefined} disabled={!t.can_edit} aria-label={`Priority: ${PRIORITY[t.priority]}`} onClick={(e) => acts.menu('priority', t, e.currentTarget)}>{PRIORITY[t.priority]}</button>
        <button type="button" tabIndex={-1} data-menu="due" className="tm-due" data-soft={!t.due || undefined} data-late={(!!t.due && t.due < today && !done) || undefined} disabled={!t.can_edit} aria-label={t.due ? `Due ${dueText(t.due, t.due_time, today)}` : 'Add a date'} onClick={(e) => acts.menu('due', t, e.currentTarget)}>{t.due ? dueText(t.due, t.due_time, today) : 'Date'}</button>
        <button type="button" tabIndex={-1} data-menu="assign" className="tm-who" disabled={!t.can_edit} aria-label={`For ${t.everyone ? 'All team' : t.assignees.map((e) => personName(people, e)).join(', ')}`} onClick={(e) => acts.menu('assign', t, e.currentTarget)}><Faces everyone={t.everyone} assignees={t.assignees} people={people} /></button>
      </div>
    </article>
  );
});

// ------------------------------------------------------------------ the open task
/** A field saved by itself: a moment after the typing stops, when it is left, and when the task is closed. */
function Draft({ value, onSave, label, max, many, required, disabled, className, placeholder, onEnter }: {
  value: string; onSave: (v: string) => void; label: string; max: number; many?: boolean; required?: boolean; disabled?: boolean; className?: string; placeholder?: string; onEnter?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const el = useRef<HTMLTextAreaElement>(null), timer = useRef(0);
  const now = useRef({ draft, value, onSave });
  useLayoutEffect(() => { now.current = { draft, value, onSave }; });
  const save = useRef(() => {
    clearTimeout(timer.current);
    const { draft: d, value: v, onSave: f } = now.current;
    if (d !== null && d.trim() !== v && (d.trim() || !required)) f(d.trim());
  });
  useEffect(() => { const s = save.current; return s; }, []);
  useLayoutEffect(() => { const x = el.current!; x.style.height = 'auto'; x.style.height = `${x.scrollHeight + 2}px`; });
  return (
    <textarea ref={el} rows={1} className={className} aria-label={label} maxLength={max} disabled={disabled} placeholder={placeholder} value={draft ?? value}
      onChange={(e) => { setDraft(many ? e.target.value : e.target.value.replace(/\n/g, ' ')); clearTimeout(timer.current); timer.current = window.setTimeout(save.current, 800); }}
      onBlur={() => { save.current(); setDraft(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !many && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (onEnter) { save.current(); onEnter(); } else e.currentTarget.blur(); } }} />
  );
}

export function TaskPanel({ t, team, today, saving, acts, onChange, onStatus, onDelete, onClose }: {
  t: Task; team: People; today: string; saving: boolean; acts: RowActs; onChange: (c: Change) => void; onStatus: (s: Status) => void; onDelete: () => void; onClose: () => void;
}) {
  const locked = !t.can_edit;                       // an assignee changes the status and the checklist only
  const [item, setItem] = useState('');
  const newItem = useRef<HTMLInputElement>(null);
  const setList = (checklist: Check[]) => onChange({ checklist });
  const addItem = () => { if (item.trim()) { setList([...t.checklist, { text: item.trim(), done: false }]); setItem(''); } };
  const names = t.everyone ? 'All team' : t.assignees.map((e) => personName(team.people, e)).join(', ');
  return (
    <aside className="tm-panel" aria-label="Open task" tabIndex={-1}>
      <div className="tm-panel-head">
        <small role="status">{saving ? 'Saving…' : 'Saved'}</small>
        {t.can_edit && <button type="button" className="tm-link tm-red" onClick={onDelete}>Delete</button>}
        <button type="button" className="tm-icon" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <Draft className="tm-panel-title" label="Title" max={300} required disabled={locked} value={t.title} onSave={(title) => onChange({ title })} />
      <div className="tm-seg tm-status" role="group" aria-label="Status">{STATUSES.map((s) => <button key={s} type="button" aria-pressed={t.status === s} onClick={() => onStatus(s)}>{STATUS[s]}</button>)}</div>
      <dl className="tm-props">
        <div><dt>Due</dt><dd><button type="button" data-menu="due" disabled={locked} data-late={(!!t.due && t.due < today && t.status !== 'done') || undefined} onClick={(e) => acts.menu('due', t, e.currentTarget)}>{t.due ? dueText(t.due, t.due_time, today) : 'Add a date'}</button></dd></div>
        <div><dt>Priority</dt><dd><button type="button" data-menu="priority" disabled={locked} onClick={(e) => acts.menu('priority', t, e.currentTarget)}><span className="tm-chip" data-color={PRIORITY_COLOR[t.priority]}>{PRIORITY[t.priority]}</span></button></dd></div>
        <div><dt>Assigned to</dt><dd><button type="button" data-menu="assign" disabled={locked} onClick={(e) => acts.menu('assign', t, e.currentTarget)}><span className="tm-avatars"><Faces everyone={t.everyone} assignees={t.assignees} people={team.people} max={5} /></span> {names}</button></dd></div>
      </dl>
      <div className="tm-field"><span>Notes</span><Draft many className="tm-input" label="Notes" max={5000} disabled={locked} placeholder={locked ? '' : 'Add notes'} value={t.notes} onSave={(notes) => onChange({ notes })} /></div>
      <div className="tm-field"><span>Checklist{t.checklist.length > 0 && <small> {t.checklist.filter((c) => c.done).length} of {t.checklist.length}</small>}</span>
        {t.checklist.map((c, i) => (
          <div key={i} className="tm-optrow">
            <input type="checkbox" className="tm-box" aria-label={`Done: ${c.text}`} checked={c.done} onChange={(e) => setList(t.checklist.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)))} />
            <Draft className="tm-item" label={`Item ${i + 1}`} max={300} required value={c.text} onSave={(text) => setList(t.checklist.map((x, j) => (j === i ? { ...x, text } : x)))} onEnter={() => newItem.current?.focus()} />
            <button type="button" className="tm-icon" aria-label={`Remove ${c.text}`} onClick={() => setList(t.checklist.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        {t.checklist.length < 50 && <input ref={newItem} className="tm-input" placeholder="Add an item and press Enter" aria-label="New checklist item" maxLength={300} value={item} onChange={(e) => setItem(e.target.value)} onBlur={addItem}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addItem(); } }} />}
      </div>
      <p className="tm-hint">Made by {t.created_by === team.me ? 'you' : personName(team.people, t.created_by)}.{t.due_time && ` Time zone: ${t.tz}.`}{locked && ' You can change the status and the checklist.'}</p>
    </aside>
  );
}
