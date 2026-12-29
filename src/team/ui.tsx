import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';

import { api, ApiError, UnauthorizedError, UnreachableError } from '../signin/api';
import { Logo } from '../site/Logo';
import { teamApi, type People, type Person } from './api';
import './team.css';

/** What the team's pages share: the sign-in gate with the top bar, dialogs, popovers and the people picker. */

export const errorText = (e: unknown): string =>
  e instanceof UnreachableError ? 'The server is not answering. Try again in a minute.'
    : e instanceof ApiError ? e.message[0].toUpperCase() + e.message.slice(1) + '.'
      : 'Something went wrong. Try again.';

type Gate = { kind: 'checking' } | { kind: 'ok'; people: People } | { kind: 'refused' } | { kind: 'failed'; msg: string };

/** The page behind a sign-in: signed out goes to /login and comes back, an account outside the team is told so. */
export function TeamPage({ path, children }: { path: '/tracker' | '/task'; children: (team: People, onError: (e: unknown) => void) => ReactNode }) {
  const navigate = useNavigate();
  const auth = new URLSearchParams(useLocation().search).get('auth');
  const [gate, setGate] = useState<Gate>({ kind: 'checking' });
  const [attempt, setAttempt] = useState(0);
  const [toast, setToast] = useState('');

  const toLogin = useCallback((reason: string | null) => {
    navigate(`/login?${new URLSearchParams({ next: path, ...(reason ? { auth: reason } : {}) })}`, { replace: true });
  }, [navigate, path]);

  useEffect(() => {
    if (auth) { toLogin(auth); return; }          // the backend sent a refused sign-in back here
    let alive = true;
    teamApi.people()
      .then((people) => { if (alive) setGate({ kind: 'ok', people }); })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof UnauthorizedError) toLogin(null);
        else if (e instanceof ApiError && e.status === 403) setGate({ kind: 'refused' });
        else setGate({ kind: 'failed', msg: errorText(e) });
      });
    return () => { alive = false; };
  }, [auth, toLogin, attempt]);

  const onError = useCallback((e: unknown) => {
    if (e instanceof UnauthorizedError) toLogin('expired');
    else setToast(errorText(e));
  }, [toLogin]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const signOut = () => { api.logout().then(() => navigate('/')).catch(onError); };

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
      {gate.kind === 'ok' ? children(gate.people, onError) : (
        <main className="tm-gate" aria-live="polite">
          {gate.kind === 'checking' && <p>Checking your account…</p>}
          {gate.kind === 'refused' && <><h1>This page is for the team</h1><p>Sign out and sign in again with your Vallix Labs account.</p></>}
          {gate.kind === 'failed' && <><h1>This page did not load</h1><p>{gate.msg}</p>
            <button type="button" className="tm-btn" onClick={() => { setGate({ kind: 'checking' }); setAttempt((n) => n + 1); }}>Try again</button></>}
        </main>
      )}
      {toast && <div role="alert" className="tm-toast"><span>{toast}</span><button type="button" aria-label="Dismiss" onClick={() => setToast('')}>×</button></div>}
    </div>
  );
}

/** A dialog on the browser's own <dialog>: it keeps the focus inside and closes on Escape. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className={'tm-dialog' + (wide ? ' tm-wide' : '')} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="tm-dialog-head"><h2>{title}</h2><button type="button" className="tm-icon" aria-label="Close" onClick={onClose}>×</button></div>
      {children}
    </dialog>
  );
}

/** A small panel by `anchor`, above everything and kept on the screen as the page scrolls or the panel grows. Closes on
 *  Escape or a click outside. */
export function Popover({ anchor, onClose, children, label }: { anchor: HTMLElement; onClose: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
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
    pop.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
    const grown = new ResizeObserver(place);
    grown.observe(pop);
    document.addEventListener('scroll', place, true);
    addEventListener('resize', place);
    return () => { grown.disconnect(); document.removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [anchor]);
  useEffect(() => {
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close.current(); anchor.focus(); } };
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
  const toggle = (e: string) => onChange(value.includes(e) ? value.filter((x) => x !== e) : [...value, e]);
  return (
    <div className="tm-people">
      <input type="text" className="tm-input" placeholder="Search a name, or type an email" aria-label="Search people" value={q} maxLength={254} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (typed) { toggle(typed); setQ(''); } } }} />
      <div className="tm-people-list">
        {all && <label className="tm-check"><input type="checkbox" checked={all.on} onChange={(e) => all.set(e.target.checked)} /><span className="tm-avatar tm-avatar-all">All</span><span>All team</span></label>}
        {shown.map((p) => (
          <label key={p.email} className="tm-check" data-off={all?.on || undefined}>
            <input type="checkbox" disabled={all?.on} checked={!!all?.on || value.includes(p.email)} onChange={() => toggle(p.email)} />
            <Avatar email={p.email} people={people} /><span>{p.name || p.email}{p.name && <small>{p.email}</small>}</span>
          </label>
        ))}
        {typed && !all?.on && <button type="button" className="tm-link" onClick={() => { toggle(typed); setQ(''); }}>Add {typed}</button>}
        {!shown.length && !typed && <p className="tm-hint">No one found. Type a full team email to add it.</p>}
      </div>
    </div>
  );
}

/** Run `fn` every `ms` while the page is on screen. */
export function useEvery(ms: number, fn: () => void) {
  const f = useRef(fn);
  useEffect(() => { f.current = fn; });
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') f.current(); }, ms);
    return () => clearInterval(t);
  }, [ms]);
}
