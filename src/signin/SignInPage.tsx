import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import type { LoginArt } from '../site/fx/login-art.js';
import { Logo } from '../site/Logo';
import { usePageMeta } from '../site/seo';
import { ApiError, api, githubSignInUrl, nextPath, signInUrl, UnauthorizedError, type Me, type Methods } from './api';

/**
 * Sign in / create an account, ported from the Claude Design file `Login.dc.html`. "Get access" opens it at /login.
 *
 * Three ways in, all ending in the same account when the verified address is the same:
 *   Google and GitHub  full-page navigations to the backend, which runs the OAuth flow, checks the account against its
 *                      allowlist and returns to /workbench (or a team page): that route forwards to the Studio, or here with
 *                      ?auth=<reason> when the backend refused. GitHub shows only when the backend has it set up.
 *   An e-mailed link   no password. The page asks for a link, then waits and asks the backend every two seconds whether it was
 *                      used. The link may be opened on ANOTHER device: its page offers "sign in the other device", and this
 *                      page then signs in. Shows only when the backend can send mail.
 * Someone already signed in goes straight on. The team's pages (/tracker, /task) send people here with ?next=<path>.
 */

type Mode = 'signin' | 'signup';

/** Why the last sign-in did not work, as reported by the backend's redirect (`?auth=...`). */
type AuthProblem = 'denied' | 'failed' | 'error' | 'expired' | 'noemail';

const PROBLEM_TEXT: Record<AuthProblem, string> = {
  denied: 'That account does not have access yet. We have sent your request to our team, and you will get an email as soon as you are in.',
  failed: 'Sign-in did not complete (it may have taken too long or been cancelled). Please try again.',
  error: 'Sign-in failed on our side. Please try again in a minute.',
  expired: 'Your session ended. Sign in again to continue.',
  noemail: 'Your GitHub account has no verified primary email. Verify one on GitHub, then try again, or use another way to sign in.',
};

const isProblem = (v: unknown): v is AuthProblem => v === 'denied' || v === 'failed' || v === 'error' || v === 'expired' || v === 'noemail';

type Auth = { kind: 'checking' } | { kind: 'signedIn'; me: Me } | { kind: 'signedOut' } | { kind: 'unreachable' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The art panel is hidden below 881px (only the logo bar stays), so the animation is only built above it. */
const WIDE = '(min-width: 881px)';

export default function SignInPage() {
  usePageMeta('/login');
  const location = useLocation();
  const navigate = useNavigate();

  // The backend reports a refused sign-in as ?auth=<reason>: read it once, then show the page as a clean /login.
  const [problem] = useState<AuthProblem | null>(() => {
    const v = new URLSearchParams(location.search).get('auth');
    return isProblem(v) ? v : null;
  });
  const [next] = useState(() => nextPath(new URLSearchParams(location.search).get('next')));
  const goTo = next === '/workbench' ? '/studio' : next;
  useEffect(() => {
    if (location.pathname !== '/login' || location.search) navigate('/login', { replace: true });
  }, [location.pathname, location.search, navigate]);

  const [auth, setAuth] = useState<Auth>({ kind: 'checking' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    api.me()
      .then((me) => { if (alive) { setAuth({ kind: 'signedIn', me }); navigate(goTo, { replace: true }); } })
      .catch((e) => { if (alive) setAuth(e instanceof UnauthorizedError ? { kind: 'signedOut' } : { kind: 'unreachable' }); });
    return () => { alive = false; };
  }, [attempt, navigate, goTo]);

  // ---- the illustration (design: login-art.js), only while the art panel is on screen
  const artRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  useEffect(() => {
    if (!wide) return;
    let alive = true;
    let art: LoginArt | null = null;
    import('../site/fx/login-art.js').then((m) => {
      if (alive && artRef.current) art = m.drawLoginArt(artRef.current, { paper: '#efeee9' });
    }).catch((e) => console.error(e));
    return () => { alive = false; art?.destroy(); };
  }, [wide]);

  // ---- which ways to sign in the backend has on (Google always)
  const [methods, setMethods] = useState<Methods | null>(null);
  useEffect(() => {
    let alive = true;
    api.methods().then((m) => { if (alive) setMethods(m); }).catch(() => { if (alive) setMethods({ google: true, github: false, email: false }); });
    return () => { alive = false; };
  }, [attempt]);

  // ---- the e-mailed link
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const [note, setNote] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);   // a link was asked for: this page is waiting for it to be used
  const [busy, setBusy] = useState(false);
  const [emailProblem, setEmailProblem] = useState('');
  const up = mode === 'signup';
  const emailErr = tried && !EMAIL_RE.test(email.trim()) ? (email.trim() ? 'Enter a valid email address.' : 'Enter your email.') : '';

  const pick = (m: Mode) => { setMode(m); setTried(false); setNote(''); setEmailProblem(''); };
  const sendLink = async (ev?: FormEvent) => {
    ev?.preventDefault();
    setTried(true); setNote(''); setEmailProblem('');
    const em = email.trim();
    if (!EMAIL_RE.test(em) || busy) return;
    setBusy(true);
    try {
      await api.emailStart(em);
      setSentTo(em);
    } catch (e) {
      setNote(e instanceof ApiError
        ? e.status === 429 ? `Too many requests. Try again${e.retryAfter ? ` in ${Math.max(1, Math.ceil(e.retryAfter / 60))} min` : ' later'}.`
          : e.status === 503 ? 'Email sign-in isn’t available right now. Use another way for now.' : e.message
        : 'Our sign-in service isn’t answering. Try again in a minute.');
    } finally {
      setBusy(false);
    }
  };

  // Waiting for the link: every two seconds, ask whether it was used. It may have been, on another device.
  useEffect(() => {
    if (!sentTo) return;
    let alive = true;
    let timer = 0;
    const t0 = Date.now();
    const tick = async () => {
      try {
        const r = await api.emailPoll();
        if (!alive) return;
        if (r.status === 'ok') { navigate(goTo, { replace: true }); return; }
        if (r.status === 'denied') { setSentTo(null); setEmailProblem(PROBLEM_TEXT.denied); return; }
        if (r.status === 'failed') { setSentTo(null); setEmailProblem(PROBLEM_TEXT.error); return; }
        if (r.status === 'gone') {
          // used in this very browser (the page behind the link signed it in): go on. Otherwise the link ran out.
          try { await api.me(); if (alive) navigate(goTo, { replace: true }); return; } catch { /* not signed in */ }
          if (alive) { setSentTo(null); setEmailProblem('That link ran out, or it was used on another device. Ask for a new one.'); }
          return;
        }
      } catch { /* a short gap in the network: keep waiting */ }
      if (!alive) return;
      if (Date.now() - t0 < 16 * 60_000) timer = window.setTimeout(tick, 2000);
      else { setSentTo(null); setEmailProblem('That link ran out. Ask for a new one.'); }
    };
    timer = window.setTimeout(tick, 2000);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [sentTo, navigate, goTo]);

  return (
    <div className="vx-login">
      <aside className="vx-art">
        <Link to="/" aria-label="Vallix Labs home" style={{ display: 'flex', width: 'max-content' }}>
          <Logo width={109} height={42} />
        </Link>
        <div className="vx-art-body">
          <h2><span style={{ color: '#2e5c36' }}>Tabular models.</span> For your problem. From your data. At <span style={{ color: '#2e5c36' }}>our speed.</span></h2>
          <div ref={artRef} className="vx-art-canvas" />
        </div>
        <div className="vx-art-foot">vallixlabs.com · Originated from P² Lab, IIT Roorkee</div>
      </aside>

      <main className="vx-login-main">
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <Link to="/" className="vx-login-back">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M14 8H3M7 4L3 8l4 4" /></svg>
            <span>Back to website</span>
          </Link>
        </div>

        <div className="vx-login-center">
          <div className="vx-login-card">
            {auth.kind === 'signedIn' ? (
              <div role="status" className="vx-login-note" data-tone="ok">
                <span>Signed in as {auth.me.email}. Opening {goTo === '/studio' ? 'Studio' : 'the page'}…</span>
                <Link to={goTo} replace>Open {goTo === '/studio' ? 'Studio' : 'the page'}</Link>
              </div>
            ) : (
              <>
                <div role="group" aria-label="Sign in or create an account" className="vx-login-tabs">
                  {([['signin', 'Sign in'], ['signup', 'Create account']] as const).map(([k, label]) => (
                    <button key={k} type="button" className="vx-login-tab" aria-pressed={mode === k} onClick={() => pick(k)}>{label}</button>
                  ))}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <h1 className="vx-login-title">{up ? 'Create your account.' : 'Welcome back.'}</h1>
                  <p className="vx-login-sub">{up ? 'Start building models from your own tables.' : 'Sign in to your Vallix Labs account.'}</p>
                </div>

                {auth.kind === 'unreachable' ? (
                  <div role="alert" className="vx-login-note" data-tone="error">
                    Our sign-in service isn’t answering. It may be restarting; please try again in a minute.{' '}
                    <button type="button" className="vx-login-textbtn" onClick={() => { setAuth({ kind: 'checking' }); setAttempt((n) => n + 1); }}>Try again</button>
                  </div>
                ) : problem && (
                  <div role="alert" className="vx-login-note" data-tone="error">{PROBLEM_TEXT[problem]}</div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <a href={signInUrl(next)} className="vx-login-oauth">
                    <GoogleMark />
                    <span>{up ? 'Sign up with Google' : 'Continue with Google'}</span>
                  </a>
                  {methods?.github && (
                    <a href={githubSignInUrl(next)} className="vx-login-oauth">
                      <GitHubMark />
                      <span>{up ? 'Sign up with GitHub' : 'Continue with GitHub'}</span>
                    </a>
                  )}
                </div>

                {methods?.email && (
                  <>
                    <div aria-hidden="true" className="vx-login-or">
                      <span />
                      <span>or with a link by email</span>
                      <span />
                    </div>

                    {sentTo ? (
                      <div role="status" aria-live="polite" className="vx-login-note" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <strong>Check your email</strong>
                        <span>
                          We sent a sign-in link to {sentTo}. Open it on any device. If you open it on a different device from this one,
                          choose “Yes, sign in the other device”, and this page signs you in.
                        </span>
                        <span>
                          <button type="button" className="vx-login-textbtn" disabled={busy} onClick={() => void sendLink()}>Send again</button>
                          {' · '}
                          <button type="button" className="vx-login-textbtn" onClick={() => setSentTo(null)}>Use a different email</button>
                        </span>
                      </div>
                    ) : (
                      <form onSubmit={sendLink} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18, margin: 0 }}>
                        <div className="vx-login-field">
                          <label htmlFor="vx-email" className="vx-login-label">Email</label>
                          <input id="vx-email" className="vx-input" type="text" inputMode="email" autoComplete="email" spellCheck={false} autoCapitalize="none" placeholder="you@company.com" value={email} onChange={(ev) => { setEmail(ev.target.value); setNote(''); }} aria-invalid={!!emailErr} aria-describedby={emailErr ? 'vx-email-err' : undefined} />
                          {emailErr && <div id="vx-email-err" className="vx-login-err">{emailErr}</div>}
                        </div>
                        <button type="submit" className="vx-login-submit" disabled={busy}>
                          <span>{busy ? 'Sending…' : 'Email me a sign-in link'}</span>
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4" /></svg>
                        </button>
                      </form>
                    )}

                    {emailProblem && <div role="alert" className="vx-login-note" data-tone="error">{emailProblem}</div>}
                  </>
                )}

                <div role="status" aria-live="polite">
                  {note && <div className="vx-login-note">{note}</div>}
                </div>

                <p className="vx-login-fine">We receive your name, email address and profile picture from the account you sign in with (Google or GitHub), or just your email address for a link, and use them only to identify you.</p>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

/** Google's "G" in its standard colours (Google's branding rules for sign-in buttons do not allow a recoloured "G"). */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** GitHub's mark, in ink. */
function GitHubMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
