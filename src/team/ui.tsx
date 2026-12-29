import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';

import { api, ApiError, UnauthorizedError, UnreachableError } from '../signin/api';
import { Logo } from '../site/Logo';
import { cache, teamApi, type People, type Person } from './api';
import './team.css';

/** What the team's pages share: the sign-in gate with the top bar, messages with Undo, keyboard shortcuts, dialogs, menus
 *  and the people picker. */

/** Show a message for a few seconds, with an Undo when `undo` is given. */
export type Say = (text: string, undo?: () => void) => void;
export type PageTools = { team: People; onError: (e: unknown) => void; say: Say };

export const errorText = (e: unknown): string =>
  e instanceof UnreachableError ? 'The server is not answering. Try again in a minute.'
    : e instanceof ApiError ? e.message[0].toUpperCase() + e.message.slice(1) + '.'
      : 'Something went wrong. Try again.';

/** How long Undo is offered. */
export const UNDO_MS = 6000;

type Gate = { kind: 'checking' } | { kind: 'ok'; people: People } | { kind: 'refused' } | { kind: 'failed'; msg: string };

/** The page behind a sign-in: signed out goes to /login and comes back, an account outside the team is told so. */
export function TeamPage({ path, children }: { path: '/tracker' | '/task'; children: (tools: PageTools) => ReactNode }) {
  const navigate = useNavigate();
  const auth = new URLSearchParams(useLocation().search).get('auth');
  // The people read before in this tab open the page at once. The server is asked every time all the same, and every
  // call checks the session again, so this only shows what this tab has shown already.
  const [gate, setGate] = useState<Gate>(() => { const people = cache.get<People>('people'); return people && !auth ? { kind: 'ok', people } : { kind: 'checking' }; });
  const [attempt, setAttempt] = useState(0);
  const [toast, setToast] = useState<{ text: string; bad?: boolean; undo?: () => void } | null>(null);

  const toLogin = useCallback((reason: string | null) => {
    cache.clear();
    navigate(`/login?${new URLSearchParams({ next: path, ...(reason ? { auth: reason } : {}) })}`, { replace: true });
  }, [navigate, path]);

  useEffect(() => {
    if (auth) { toLogin(auth); return; }          // the backend sent a refused sign-in back here
    let alive = true;
    teamApi.people()
      .then((people) => {
        if (!alive) return;
        cache.set('people', people);
        setGate((g) => (g.kind === 'ok' && JSON.stringify(g.people) === JSON.stringify(people) ? g : { kind: 'ok', people }));
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof UnauthorizedError) toLogin(null);
        else if (e instanceof ApiError && e.status === 403) { cache.clear(); setGate({ kind: 'refused' }); }
        else setGate((g) => (g.kind === 'ok' ? g : { kind: 'failed', msg: errorText(e) }));
      });
    return () => { alive = false; };
  }, [auth, toLogin, attempt]);

  const onError = useCallback((e: unknown) => {
    if (e instanceof UnauthorizedError) toLogin('expired');
    else setToast({ text: errorText(e), bad: true });
  }, [toLogin]);
  const say = useCallback<Say>((text, undo) => setToast({ text, undo }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [toast]);

  const signOut = () => { api.logout().then(() => { cache.clear(); navigate('/'); }).catch(onError); };
  useKeys({ 'g t': () => navigate('/task'), 'g d': () => navigate('/tracker') });

  return (
    <div className="tm">
      <header className="tm-top">
        <Link to="/" aria-label="Vallix Labs home" className="tm-logo"><Logo width={94} height={36} /></Link>
        <nav className="tm-tabs" aria-label="Team pages">
          <NavLink to="/tracker">Tracker</NavLink>
          <NavLink to="/task">Tasks</NavLink>
        </nav>
        {gate.kind !== 'checking' && gate.kind !== 'failed' && (
          <div className="tm-me">
            {gate.kind === 'ok' && <span className="tm-email">{gate.people.me}{gate.people.admin && <b> Admin</b>}</span>}
            <button type="button" className="tm-link" onClick={signOut}>Sign out</button>
          </div>
        )}
      </header>
      {gate.kind === 'ok' ? children({ team: gate.people, onError, say }) : (
        <main className="tm-gate" aria-live="polite">
          {gate.kind === 'checking' && <p>Checking your account…</p>}
          {gate.kind === 'refused' && <><h1>This page is for the team</h1><p>Sign out and sign in again with your Vallix Labs account.</p></>}
          {gate.kind === 'failed' && <><h1>This page did not load</h1><p>{gate.msg}</p>
            <button type="button" className="tm-btn" onClick={() => { setGate({ kind: 'checking' }); setAttempt((n) => n + 1); }}>Try again</button></>}
        </main>
      )}
      {toast && (
        <div role={toast.bad ? 'alert' : 'status'} className="tm-toast" data-bad={toast.bad || undefined}><span>{toast.text}</span>
          {toast.undo && <button type="button" className="tm-toast-undo" onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>}
          <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>×</button></div>
      )}
    </div>
  );
}

/** A dialog on the browser's own <dialog>: it keeps the focus inside and closes on Escape. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();                                     // puts the focus on the first control, which is Close
    d.querySelector<HTMLElement>('input:not([type="checkbox"])')?.focus();
  }, []);
  return (
    <dialog ref={ref} className={'tm-dialog' + (wide ? ' tm-wide' : '')} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="tm-dialog-head"><h2>{title}</h2><button type="button" className="tm-icon" aria-label="Close" onClick={onClose}>×</button></div>
      {children}
    </dialog>
  );
}

/** A small panel by `anchor`, above everything and kept on the screen as the page scrolls or the panel grows. Closes on
 *  Escape or a click outside. After Escape the focus goes to the anchor, or where `back` puts it. */
export function Popover({ anchor, onClose, back, children, label }: { anchor: HTMLElement; onClose: () => void; back?: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef({ onClose, back });
  useEffect(() => { close.current = { onClose, back }; });
  useLayoutEffect(() => {
    const pop = ref.current!;
    const place = () => {
      const a = anchor.getBoundingClientRect(), p = pop.getBoundingClientRect();
      const fits = a.bottom + 4 + p.height <= innerHeight - 8;
      const top = fits ? a.bottom + 4 : a.top - 4 - p.height >= 8 ? a.top - 4 - p.height : innerHeight - 8 - p.height;
      pop.style.left = `${Math.max(8, Math.min(a.left, innerWidth - p.width - 8))}px`;
      pop.style.top = `${Math.max(8, top)}px`;
    };
    place();
    (pop.querySelector<HTMLElement>('[aria-checked="true"]') ?? pop.querySelector<HTMLElement>('input, select, button'))?.focus({ preventScroll: true });
    const grown = new ResizeObserver(place);
    grown.observe(pop);
    document.addEventListener('scroll', place, true);
    addEventListener('resize', place);
    return () => { grown.disconnect(); document.removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [anchor]);
  useEffect(() => {
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current.onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close.current.onClose(); if (close.current.back) close.current.back(); else anchor.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [anchor]);
  return createPortal(<div ref={ref} role="dialog" aria-label={label} className="tm tm-pop">{children}</div>, document.body);
}

export const personName = (people: Person[], email: string) => people.find((p) => p.email === email)?.name || email;

export function Avatar({ email, people }: { email: string; people: Person[] }) {
  const name = personName(people, email);
  const letters = name.split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  let h = 0;
  for (const ch of email) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return <span className="tm-avatar" title={name === email ? email : `${name} (${email})`} style={{ background: `hsl(${h} 32% 84%)` }}>{letters}</span>;
}

/**
 * Choose several people. Someone of the team who has not signed in yet is not in the list, so a full address can be
 * typed too (the server checks that it is a team address). `all`: an extra first choice, All team.
 */
export function PeoplePicker({ people, value, onChange, all, exclude }: {
  people: Person[]; value: string[]; onChange: (v: string[]) => void; exclude?: string;
  all?: { on: boolean; set: (on: boolean) => void };
}) {
  const [q, setQ] = useState('');
  const known = [...people, ...value.filter((e) => !people.some((p) => p.email === e)).map((email) => ({ email, name: '' }))].filter((p) => p.email !== exclude);
  const s = q.trim().toLowerCase();
  const shown = known.filter((p) => !s || p.email.includes(s) || p.name.toLowerCase().includes(s));
  const typed = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s !== exclude && !known.some((p) => p.email === s) ? s : '';
  const allShown = !!all && (!s || 'all team'.includes(s));
  const toggle = (e: string) => onChange(value.includes(e) ? value.filter((x) => x !== e) : [...value, e]);
  return (
    <div className="tm-people">
      <input type="text" className="tm-input" placeholder="Search a name, or type an email" aria-label="Search people" value={q} maxLength={254} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          if (!s) return;
          if (allShown) all!.set(!all!.on); else if (typed) toggle(typed); else if (shown.length && !all?.on) toggle(shown[0].email); else return;
          setQ('');
        }} />
      <div className="tm-people-list">
        {allShown && <label className="tm-check"><input type="checkbox" checked={all!.on} onChange={(e) => all!.set(e.target.checked)} /><span className="tm-avatar tm-avatar-all">All</span><span>All team</span></label>}
        {shown.map((p) => (
          <label key={p.email} className="tm-check" data-off={all?.on || undefined}>
            <input type="checkbox" disabled={all?.on} checked={!!all?.on || value.includes(p.email)} onChange={() => toggle(p.email)} />
            <Avatar email={p.email} people={people} /><span>{p.name || p.email}{p.name && <small>{p.email}</small>}</span>
          </label>
        ))}
        {typed && !all?.on && <button type="button" className="tm-link" onClick={() => { toggle(typed); setQ(''); }}>Add {typed}</button>}
        {!shown.length && !typed && !allShown && <p className="tm-hint">No one found. Type a full team email to add it.</p>}
      </div>
    </div>
  );
}

/** A list to pick one from: arrow keys move, Enter picks, and a number picks that line. */
export function Menu<T extends string>({ items, value, onPick }: { items: { id: T; label: ReactNode; hint?: string }[]; value?: T; onPick: (id: T) => void }) {
  return (
    <div role="menu" className="tm-options" onKeyDown={(e) => {
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>('button')], at = all.indexOf(document.activeElement as HTMLElement);
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) all[(at + step + all.length) % all.length].focus();
      else if (/^[1-9]$/.test(e.key) && items[+e.key - 1]) onPick(items[+e.key - 1].id);
      else return;
      e.preventDefault();
    }}>
      {items.map((x) => <button key={x.id} type="button" role="menuitemradio" aria-checked={x.id === value} onClick={() => onPick(x.id)}><span>{x.label}</span>{x.hint && <small>{x.hint}</small>}</button>)}
    </div>
  );
}

// ------------------------------------------------------------------ keyboard
const KEYS_OFF = 'vallix.team.keys-off';
/** Single keys can be turned off: someone who talks to the computer would set them off by speaking (WCAG 2.1.4). */
const keysOff = () => { try { return localStorage.getItem(KEYS_OFF) === '1'; } catch { return false; } };
const WHILE_TYPING = new Set(['Escape', 'ctrl+Enter', 'ctrl+k']);

/**
 * Shortcuts of the page, by name: 'n', '?', 'Enter', 'ctrl+k' (Cmd on a Mac), 'alt+shift+ArrowUp', or 'g t' for one key
 * after another. Letters do nothing while the person types in a field, or while a dialog or a menu is open.
 */
export function useKeys(keys: Record<string, (e: KeyboardEvent) => void>) {
  const now = useRef(keys);
  useEffect(() => { now.current = keys; });
  useEffect(() => {
    let lead = '', at = 0;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], .tm-pop[role="dialog"]')) return;
      const one = e.key.length === 1, mod = (e.ctrlKey || e.metaKey ? 'ctrl+' : '') + (e.altKey ? 'alt+' : '') + (e.shiftKey && !one ? 'shift+' : '');
      const name = mod + (one ? e.key.toLowerCase() : e.key);
      if (el.matches?.('textarea, select, input:not([type="checkbox"])') && !WHILE_TYPING.has(name)) return;
      if ((name === 'Enter' || name === ' ') && el.matches?.('button, a, summary, input')) return;      // it presses that control
      if (one && !mod && keysOff()) return;
      const two = `${lead} ${name}`, after = lead === 'g' && e.timeStamp - at < 1200, run = now.current[after ? two : name];
      lead = one && !mod ? name : ''; at = e.timeStamp;
      if (!run) return;
      if (after) lead = '';
      e.preventDefault();
      run(e);
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
/** A shortcut as keys: "ctrl+k" as Ctrl K, or ⌘ K on a Mac. */
export function Keys({ of }: { of: string }) {
  const name: Record<string, string> = { ctrl: MAC ? '⌘' : 'Ctrl', alt: MAC ? '⌥' : 'Alt', shift: 'Shift', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del', Escape: 'Esc', ' ': 'Space' };
  return <span className="tm-keys">{of.split(/(?<=.)[+ ](?=.)/).map((k, i) => <kbd key={i}>{name[k] ?? (k.length === 1 ? k.toUpperCase() : k)}</kbd>)}</span>;
}

/** The list of shortcuts, with the switch for the single keys. */
export function KeysDialog({ groups, onClose }: { groups: [string, [string[], string][]][]; onClose: () => void }) {
  const [off, setOff] = useState(keysOff);
  const change = (v: boolean) => { setOff(v); try { localStorage.setItem(KEYS_OFF, v ? '1' : '0'); } catch { /* the choice holds only where storage does */ } };
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} wide>
      <div className="tm-keylist">
        {groups.map(([title, rows]) => (
          <section key={title}><h3>{title}</h3>
            <dl>{rows.map(([keys, what]) => <div key={what}><dt>{what}</dt><dd>{keys.map((k, i) => <span key={k}>{i > 0 && <small> or </small>}<Keys of={k} /></span>)}</dd></div>)}</dl></section>
        ))}
      </div>
      <label className="tm-check"><input type="checkbox" checked={!off} onChange={(e) => change(!e.target.checked)} /><span>Use single key shortcuts<small>Turn this off if you use voice input, or if you press them by accident.</small></span></label>
    </Dialog>
  );
}

/** Things to do in a few seconds unless they are cancelled (that is Undo). Leaving the page does them at once. */
export function useLater() {
  const [jobs] = useState(() => {
    const m = new Map<string, { timer: number; run: () => void }>();
    const cancel = (id: string) => { const j = m.get(id); if (j) clearTimeout(j.timer); return m.delete(id); };
    return {
      has: (id: string) => m.has(id), cancel,
      add: (id: string, run: () => void) => { m.set(id, { run, timer: window.setTimeout(() => { m.delete(id); run(); }, UNDO_MS) }); },
      flush: () => { for (const [id, j] of [...m]) { cancel(id); j.run(); } },
    };
  });
  useEffect(() => { addEventListener('pagehide', jobs.flush); return () => { removeEventListener('pagehide', jobs.flush); jobs.flush(); }; }, [jobs]);
  return jobs;
}

/** Run `fn` every `ms` while the page is on screen, and when it comes back on screen. */
export function useEvery(ms: number, fn: () => void) {
  const f = useRef(fn);
  useEffect(() => { f.current = fn; });
  useEffect(() => {
    const run = () => { if (document.visibilityState === 'visible') f.current(); };
    const t = setInterval(run, ms);
    document.addEventListener('visibilitychange', run);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', run); };
  }, [ms]);
}
