import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

import type { Check, People, Person, Priority, Status, Task } from './api';
import { dueText, nextMonday, plus, showDay } from './days';
import { nextAt, readWhen } from './quick';
import type { Change } from './store';
import { Avatar, personName } from './ui';

/** The parts of the task page: one task as a line, the open task, the date and the time picker. */

export const STATUS: Record<Status, string> = { todo: 'To do', doing: 'In progress', done: 'Done' };
export const STATUSES = Object.keys(STATUS) as Status[];
export const PRIORITY: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
export const PRIORITIES = Object.keys(PRIORITY) as Priority[];
const PRIORITY_COLOR = { high: 'red', medium: 'yellow', low: 'grey' };
const nowTime = () => new Date().toTimeString().slice(0, 5);
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function Faces({ everyone, assignees, people, max = 3 }: { everyone: boolean; assignees: string[]; people: Person[]; max?: number }) {
  if (everyone) return <span className="tm-avatar tm-avatar-all" title="All team">All</span>;
  return <>{assignees.slice(0, max).map((e) => <Avatar key={e} email={e} people={people} />)}{assignees.length > max && <small>+{assignees.length - max}</small>}</>;
}

// ------------------------------------------------------------------ dates
/** Type a day ("fri 3pm", "12 jan"), take a usual one, or use the browser's calendar. */
export function DuePicker({ due, time, today, onPick }: { due: string | null; time: string | null; today: string; onPick: (due: string | null, time: string | null) => void }) {
  const [said, setSaid] = useState('');
  const [d, setD] = useState(due ?? '');
  const [t, setT] = useState(time ?? '');
  const typed = said.trim() !== '', read = typed ? readWhen(said, today, nowTime()) : null;
  const usual: [string, string][] = [['Today', today], ['Tomorrow', plus(today, 1)], ['Next Monday', nextMonday(today)], ['In a week', plus(today, 7)]];
  return (
    <div className="tm-form">
      <input className="tm-input" aria-label="Type a date" placeholder="Type a date, like fri 3pm" value={said} maxLength={60} onChange={(e) => setSaid(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (read) onPick(read.due, read.due_time ?? time); } }} />
      {typed && <p className="tm-hint" role="status">{read ? `${dueText(read.due, read.due_time ?? time, today)}. Press Enter.` : 'This is not a date yet.'}</p>}
      {!typed && <div className="tm-options">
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

/** The time of a task. Without a date it is for the next time the clock shows it. */
export function TimePicker({ due, time, today, onPick }: { due: string | null; time: string | null; today: string; onPick: (due: string | null, time: string | null) => void }) {
  const [v, setV] = useState(time ?? '');
  const on = v && (due ?? nextAt(v, today, nowTime()));
  return (
    <form className="tm-form" onSubmit={(e) => { e.preventDefault(); if (on) onPick(on, v); }}>
      <label className="tm-field"><span>Time</span><input type="time" className="tm-input" value={v} onChange={(e) => setV(e.target.value.slice(0, 5))} /></label>
      {on && <p className="tm-hint" role="status">{dueText(on, v, today)}</p>}
      <div className="tm-actions">{time && <button type="button" className="tm-btn" onClick={() => onPick(due, null)}>No time</button>}<button className="tm-btn tm-dark" disabled={!on}>Set</button></div>
    </form>
  );
}

// ------------------------------------------------------------------ one task
export type MenuKind = 'main' | 'due' | 'time' | 'priority' | 'assign';
export type LineActs = {
  /** The written title is to be kept. */
  title: (t: Task, title: string) => void;
  toggle: (t: Task) => void;
  menu: (kind: MenuKind, t: Task, at: HTMLElement) => void;
  /** Enter: a new line under this one. */
  next: (t: Task) => void;
  /** Backspace in an empty line. */
  erase: (t: Task) => void;
  step: (t: Task, n: number, column: number) => void;
  /** The focus has left the line for `to`. */
  leave: (to: Node | null) => void;
};

/**
 * A task as a line to write in. `fresh`: it is not a task yet, it becomes one with its first words. The title is kept a
 * moment after the typing stops, and when the line is left. The line itself can have the focus too (Escape): then the
 * page's single keys act on it.
 */
export const TaskLine = memo(function TaskLine({ t, today, open, fresh, acts }: { t: Task; today: string; open: boolean; fresh: boolean; acts: LineActs }) {
  const [text, setText] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null), dots = useRef<HTMLButtonElement>(null), timer = useRef(0);
  const now = useRef({ text, t, fresh });
  useLayoutEffect(() => { now.current = { text, t, fresh }; });
  const keep = useCallback((enter = false) => {
    clearTimeout(timer.current);
    const x = now.current, title = (x.text ?? (enter && x.fresh ? x.t.title : '')).trim();
    if (title && (x.fresh || title !== x.t.title)) acts.title(x.t, title);
  }, [acts]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = text ?? t.title, done = t.status === 'done', locked = !t.can_edit;
  const stay = (e: PointerEvent) => e.preventDefault();          // a press on a tag leaves the focus in the text

  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget, mod = e.ctrlKey || e.metaKey, empty = !shown.trim();
    const n = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === 'Enter') {
      if (!empty) { keep(true); if (mod) acts.toggle(t); else acts.next(t); }
    } else if (mod && e.key === '/') { keep(); acts.menu('main', t, dots.current!); }
    else if (e.key === 'Backspace' && !shown && !locked) acts.erase(t);
    else if (e.key === 'Escape') { if (fresh && empty) acts.erase(t); else el.closest<HTMLElement>('[data-task]')!.focus({ preventScroll: true }); }
    else if (n && !mod && !e.shiftKey && !e.altKey && (el.clientHeight < 48 || el.selectionStart === (n < 0 ? 0 : shown.length))) acts.step(t, n, el.selectionStart);
    else return;
    e.preventDefault();
  };
  return (
    <article className="tm-line" data-task={t.id} data-done={done || undefined} data-open={open || undefined} tabIndex={-1} aria-label={shown || 'New task'}
      onClick={(e) => { if (e.target === e.currentTarget) field.current!.focus(); }}
      onBlur={(e) => { if (document.activeElement !== e.target && !e.currentTarget.contains(e.relatedTarget)) acts.leave(e.relatedTarget); }}>
      <input type="checkbox" className="tm-tick" tabIndex={-1} checked={done} disabled={fresh} aria-label={`Done: ${shown}`} onChange={() => acts.toggle(t)} />
      <button type="button" tabIndex={-1} className="tm-chip tm-level" data-color={PRIORITY_COLOR[t.priority]} disabled={locked} aria-label={`Priority: ${PRIORITY[t.priority]}`} onPointerDown={stay} onClick={(e) => acts.menu('priority', t, e.currentTarget)}>{PRIORITY[t.priority]}</button>
      <div className="tm-write" data-text={shown}>
        <textarea ref={field} rows={1} aria-label="Task" maxLength={300} readOnly={locked} value={shown} enterKeyHint="next" placeholder={fresh ? 'Write a task and press Enter' : ''}
          onChange={(e) => { setText(e.target.value.replace(/\s*\n\s*/g, ' ')); clearTimeout(timer.current); timer.current = window.setTimeout(keep, 800); }}
          onBlur={() => { keep(); setText(null); }} onKeyDown={key} />
      </div>
      {fresh && t.title && <small className="tm-err">Not saved. Press Enter to try again.</small>}
      {t.due && <button type="button" tabIndex={-1} className="tm-due" data-late={(t.due < today && !done) || undefined} disabled={locked} aria-label={`Due ${dueText(t.due, t.due_time, today)}`} onPointerDown={stay} onClick={(e) => acts.menu('due', t, e.currentTarget)}>{dueText(t.due, t.due_time, today)}</button>}
      <button ref={dots} type="button" className="tm-icon tm-dots" aria-haspopup="dialog" aria-label={`Options: ${shown || 'new task'}`} onPointerDown={stay} onClick={(e) => acts.menu('main', t, e.currentTarget)}>⋯</button>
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
  t: Task; team: People; today: string; saving: boolean; acts: Pick<LineActs, 'menu'>; onChange: (c: Change) => void; onStatus: (s: Status) => void; onDelete: () => void; onClose: () => void;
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
        <div><dt>Due</dt><dd><button type="button" disabled={locked} data-late={(!!t.due && t.due < today && t.status !== 'done') || undefined} onClick={(e) => acts.menu('due', t, e.currentTarget)}>{t.due ? dueText(t.due, t.due_time, today) : 'Add a date'}</button></dd></div>
        <div><dt>Priority</dt><dd><button type="button" disabled={locked} onClick={(e) => acts.menu('priority', t, e.currentTarget)}><span className="tm-chip" data-color={PRIORITY_COLOR[t.priority]}>{PRIORITY[t.priority]}</span></button></dd></div>
        <div><dt>Assigned to</dt><dd><button type="button" disabled={locked} onClick={(e) => acts.menu('assign', t, e.currentTarget)}><span className="tm-avatars"><Faces everyone={t.everyone} assignees={t.assignees} people={team.people} max={5} /></span> {names}</button></dd></div>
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
