import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { useSearchParams } from 'react-router-dom';

import { ApiError } from '../signin/api';
import { usePageMeta } from '../site/seo';
import { cache, COLORS, hasOptions, teamApi, TYPES, type CellValue, type Column, type ColumnType, type Database, type DatabaseItem, type Option, type OptionDraft, type People, type Row } from './api';
import { useDrag } from './drag';
import { Avatar, Dialog, errorText, Keys, KeysDialog, PeoplePicker, personName, Popover, TeamPage, useEvery, useKeys, useLater, type PageTools, type Say } from './ui';

/**
 * The tracker: databases with typed columns, each open to its owner, the people it is shared with and the admin.
 * Left: the databases this person can open, with a search by name and by person. Right: the open one (?db=<id>) as
 * a table edited in place; every cell is saved on its own when it is left. Rows and columns are moved by dragging
 * their handle, from their menu, or with the keyboard. The page reads the database again every 15 seconds, so other
 * people's changes appear. On a phone the page shows the list or the open database, and each row is a card.
 */
export default function TrackerPage() {
  usePageMeta('/tracker');
  return <TeamPage path="/tracker">{(tools) => <Tracker key={tools.team.me} {...tools} />}</TeamPage>;
}

type Fail = (e: unknown) => void;

const KEYS: [string, [string[], string][]][] = [
  ['Anywhere', [[['n'], 'New row'], [['c'], 'New column'], [['b'], 'New database'], [['/'], 'Filter the rows, or search'], [['g t'], 'Go to the tasks'], [['?'], 'This list']]],
  ['In the table', [[['Enter'], 'Save, and go to the cell below'], [['shift+Enter'], 'Save, and go to the cell above'], [['Tab'], 'Next cell'], [['ArrowUp', 'ArrowDown'], 'Cell above or below'], [['ctrl+Enter'], 'New row'], [['Escape'], 'Put the old value back']]],
  ['Move', [[['alt+shift+ArrowUp', 'alt+shift+ArrowDown'], 'Move the row up or down'], [['alt+shift+ArrowLeft', 'alt+shift+ArrowRight'], 'Move the column left or right']]],
];

function Tracker({ team, onError, say }: PageTools) {
  const [params, setParams] = useSearchParams();
  const open = params.get('db');
  const [list, setList] = useState<DatabaseItem[] | null>(() => cache.get('databases'));
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState({ q: '', person: '' });
  const [creating, setCreating] = useState(false);
  const [help, setHelp] = useState(false);
  const find = useRef<HTMLInputElement>(null);

  const latest = useRef(0);
  const load = useCallback(() => {
    const n = ++latest.current;
    teamApi.databases(search.q, search.person).then((l) => { if (n === latest.current) { setList(l); if (!search.q && !search.person) cache.set('databases', l); } }).catch(onError);
  }, [search, onError]);
  useEffect(load, [load]);
  useEvery(30_000, load);

  const go = useCallback((id: string | null) => setParams(id ? { db: id } : {}), [setParams]);
  const submit = (e: FormEvent) => { e.preventDefault(); setSearch((s) => ({ ...s, q: draft.trim() })); };
  useEffect(() => {                                     // the list follows the typing; the button searches at once
    const t = setTimeout(() => setSearch((s) => (s.q === draft.trim() ? s : { ...s, q: draft.trim() })), 250);
    return () => clearTimeout(t);
  }, [draft]);
  useKeys({ b: () => setCreating(true), '?': () => setHelp(true), ...(open ? {} : { '/': () => find.current?.focus() }), Escape: (e) => (e.target as HTMLElement).blur() });
  const searching = !!(search.q || search.person);

  return (
    <div className="tm-split" data-open={!!open || undefined}>
      <aside className="tm-side">
        <button type="button" className="tm-btn tm-dark" onClick={() => setCreating(true)}>New database</button>
        <form className="tm-search" role="search" onSubmit={submit}>
          <input ref={find} type="search" className="tm-input" placeholder="Database name" aria-label="Database name" maxLength={200} value={draft}
            onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="tm-btn">Search</button>
        </form>
        <label className="tm-field"><span>Person with access</span>
          <select className="tm-input" value={search.person} onChange={(e) => setSearch((s) => ({ ...s, person: e.target.value }))}>
            <option value="">Anyone</option>
            {team.people.map((p) => <option key={p.email} value={p.email}>{p.email === team.me ? `${p.name || p.email} (you)` : p.name || p.email}</option>)}
          </select>
        </label>
        <nav className="tm-dbs" aria-label="Databases">
          {list?.map((d) => (
            <button key={d.id} type="button" className="tm-db" aria-current={d.id === open || undefined} onClick={() => go(d.id)}>
              <span>{d.name}</span><small>{d.rows} {d.rows === 1 ? 'row' : 'rows'} · {d.owner === team.me ? 'yours' : personName(team.people, d.owner)}</small>
            </button>
          ))}
          {list?.length === 0 && <p className="tm-hint">{searching ? 'No database matches this search.' : 'You have no databases yet.'}</p>}
          {!list && <p className="tm-hint">Loading…</p>}
        </nav>
        <button type="button" className="tm-link tm-keysbtn" onClick={() => setHelp(true)}>Keyboard shortcuts <Keys of="?" /></button>
      </aside>
      {open ? <DatabaseView key={open} id={open} team={team} onError={onError} say={say} onChanged={load} onBack={() => go(null)} onGone={() => { go(null); load(); }} /> : (
        <main className="tm-empty"><h1>Choose a database</h1><p>Open one from the list, or make a new one and choose who can use it.</p></main>
      )}
      {help && <KeysDialog groups={KEYS} onClose={() => setHelp(false)} />}
      {creating && <CreateDialog team={team} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); go(id); load(); }} />}
    </div>
  );
}

function CreateDialog({ team, onClose, onDone }: { team: People; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState('');
  const [access, setAccess] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    teamApi.createDatabase(name, access).then((r) => onDone(r.id)).catch((x) => { setErr(errorText(x)); setBusy(false); });
  };
  return (
    <Dialog title="New database" onClose={onClose}>
      <form onSubmit={submit} className="tm-form">
        <label className="tm-field"><span>Name</span><input autoFocus className="tm-input" value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} /></label>
        <div className="tm-field"><span>People with access</span>
          <PeoplePicker people={team.people} value={access} onChange={setAccess} exclude={team.me} />
          <p className="tm-hint">You and the admin always have access.</p>
        </div>
        {err && <p role="alert" className="tm-err">{err}</p>}
        <div className="tm-actions"><button type="button" className="tm-btn" onClick={onClose}>Cancel</button><button type="submit" className="tm-btn tm-dark" disabled={busy || !name.trim()}>Create database</button></div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ one database
type Sort = { col: string; dir: 1 | -1 } | null;

/** A cell as text, for the filter and for sorting. */
function plain(c: Column, v: CellValue | undefined, team: People): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => (c.type === 'person' ? personName(team.people, x) : c.options?.find((o) => o.id === x)?.name ?? '')).join(' ');
  if (c.options) return c.options.find((o) => o.id === v)?.name ?? '';
  return String(v);
}
function compare(c: Column, a: Row, b: Row, team: People): number {
  const x = a.cells[c.id] ?? null, y = b.cells[c.id] ?? null;
  if (c.type === 'number') return Number(x) - Number(y);
  if (c.type === 'checkbox') return Number(!!x) - Number(!!y);
  if (c.type === 'status' || c.type === 'select') { const at = (v: CellValue) => c.options!.findIndex((o) => o.id === v); return at(x) - at(y); }
  return plain(c, x, team).localeCompare(plain(c, y, team), undefined, { numeric: true });
}

/** Databases read in this tab: going back to one shows it at once, then reads it again. */
const seen = new Map<string, { of: string; db: Database }>();

type GridActs = {
  cell: (row: string, col: string, v: CellValue) => void;
  grab: (e: PointerEvent, row: string) => void;
  menu: (row: string, at: HTMLElement) => void;
};
const rowEls = (table: HTMLElement | null) => [...(table?.querySelectorAll<HTMLElement>('tbody tr[data-move]') ?? [])];
const FIELD = 'input, select, button';

function DatabaseView({ id, team, onError, say, onChanged, onBack, onGone }: { id: string; team: People; onError: Fail; say: Say; onChanged: () => void; onBack: () => void; onGone: () => void }) {
  const [db, setDb] = useState<Database | null>(() => { const s = seen.get(id); return s?.of === team.me ? s.db : null; });
  const [missing, setMissing] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<Sort>(null);
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const [menu, setMenu] = useState<{ at: HTMLElement; col: Column | null } | null>(null);
  const [rowMenu, setRowMenu] = useState<{ at: HTMLElement; row: string } | null>(null);
  const [told, setTold] = useState('');                // what a screen reader is told after a move
  const table = useRef<HTMLTableElement>(null), box = useRef<HTMLDivElement>(null), filterBox = useRef<HTMLInputElement>(null);
  const addCol = useRef<HTMLButtonElement>(null);
  const later = useLater();
  useEffect(() => { if (db) seen.set(id, { of: team.me, db }); }, [db, id, team.me]);

  // Changes are shown at once and sent after. A reading that began before a change, or while one is on its way, would
  // undo it on the page: it is dropped. A row made here keeps the id the page gave it (`page`: the server's id to it).
  const s = useRef({ pending: 0, epoch: 0, failed: false, order: Promise.resolve() as Promise<unknown>, server: new Map<string, Promise<string>>(), page: new Map<string, string>() }).current;
  const sid = useCallback((row: string) => s.server.get(row) ?? Promise.resolve(row), [s]);
  const load = useCallback(() => {
    if (s.pending) return;
    const n = s.epoch;
    teamApi.database(id).then((d) => {
      if (n !== s.epoch) return;
      setDb((old) => {
        const had = new Map(old?.rows.map((r) => [r.id, r]));
        const rows = d.rows.map((r) => ({ ...r, id: s.page.get(r.id) ?? r.id })).filter((r) => !later.has(r.id))
          .map((r) => { const o = had.get(r.id); return o && JSON.stringify(o) === JSON.stringify(r) ? o : r; });
        return { ...d, rows, columns: old && JSON.stringify(old.columns) === JSON.stringify(d.columns) ? old.columns : d.columns };
      });
    }).catch((e) => {
      if (e instanceof ApiError && e.status === 404) { seen.delete(id); setMissing('This database does not exist, or you do not have access to it.'); }
      else onError(e);
    });
  }, [id, onError, s, later]);
  useEffect(load, [load]);
  useEvery(15_000, load);

  /** Send a change; on failure say why and show what the server has. */
  const send = useCallback(async <T,>(call: Promise<T>, apply?: (d: Database, r: T) => Database): Promise<boolean> => {
    s.pending++; s.epoch++;
    let ok = true;
    try {
      const r = await call;
      if (apply) setDb((d) => d && apply(d, r));
    } catch (e) {
      ok = false; s.failed = true;
      onError(e);
    }
    s.pending--; s.epoch++;
    if (s.failed && !s.pending) { s.failed = false; load(); }
    return ok;
  }, [s, load, onError]);
  /** The same for changes that must arrive in the order they were made: moves and new rows. */
  const inOrder = useCallback(<T,>(call: () => Promise<T>): Promise<T> => { const p = s.order.then(call); s.order = p.catch(() => undefined); return p; }, [s]);

  const setCell = useCallback((row: string, col: string, v: CellValue) => {
    setDb((d) => d && { ...d, rows: d.rows.map((r) => (r.id === row ? { ...r, cells: { ...r.cells, [col]: v } } : r)) });
    void send(sid(row).then((r) => teamApi.editRow(id, r, { [col]: v })), (d, r) => ({       // what the server made of it, unless it was changed again
      ...d, rows: d.rows.map((x) => (x.id === row && (x.cells[col] ?? null) === v ? { ...x, cells: { ...x.cells, [col]: r.cells[col] ?? null } } : x)),
    }));
  }, [id, send, sid]);

  const rows = useMemo(() => {
    if (!db) return [];
    const f = filter.trim().toLowerCase();
    const out = f ? db.rows.filter((r) => db.columns.some((c) => plain(c, r.cells[c.id], team).toLowerCase().includes(f))) : db.rows;
    const c = sort && db.columns.find((x) => x.id === sort.col);
    if (!c) return out;
    const empty = (r: Row) => { const v = r.cells[c.id]; return v === undefined || v === null; };
    return [...out].sort((a, b) => (Number(empty(a)) - Number(empty(b))) || compare(c, a, b, team) * sort.dir);   // empty cells last
  }, [db, filter, sort, team]);

  // ---- where the focus goes after the table changed: a cell, by row and column
  const want = useRef<{ row: string; col: string | null } | null>(null);
  const cellEl = (row: string, col: string | null) => {
    const tr = rowEls(table.current).find((r) => r.dataset.move === row);
    return (col ? tr?.querySelector<HTMLElement>(`td[data-col="${CSS.escape(col)}"]`) : tr?.querySelector<HTMLElement>('td[data-col]')) ?? null;
  };
  useLayoutEffect(() => {
    if (!want.current) return;
    const td = cellEl(want.current.row, want.current.col);
    want.current = null;
    (td?.querySelector<HTMLElement>(FIELD) ?? td)?.focus();
    td?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  // ---- rows
  const addRow = () => {
    if (!db) return;
    const row = crypto.randomUUID();
    setFilter(''); setSort(null);
    setDb({ ...db, rows: [...db.rows, { id: row, cells: {} }] });
    want.current = { row, col: null };
    const made = inOrder(() => teamApi.addRow(id)).then((r) => { s.page.set(r.id, row); return r.id; });
    s.server.set(row, made);
    void send(made).then((ok) => { if (!ok) setDb((d) => d && { ...d, rows: d.rows.filter((r) => r.id !== row) }); onChanged(); });
  };
  const removeRow = (row: string) => {
    if (!db) return;
    const at = db.rows.findIndex((r) => r.id === row), gone = db.rows[at];
    if (!gone) return;
    s.epoch++;
    setDb({ ...db, rows: db.rows.filter((r) => r.id !== row) });
    later.add(row, () => void send(sid(row).then((r) => teamApi.deleteRow(id, r))).then(onChanged));
    say('Row deleted.', () => {
      if (later.cancel(row)) { s.epoch++; setDb((d) => d && { ...d, rows: [...d.rows.slice(0, at), gone, ...d.rows.slice(at)] }); }
    });
  };
  const moveRow = (row: string, before: string | null) => {
    if (!db || row === before) return;
    const left = db.rows.filter((r) => r.id !== row), to = before === null ? left.length : left.findIndex((r) => r.id === before);
    const it = db.rows.find((r) => r.id === row);
    if (!it || to < 0 || db.rows.indexOf(it) === to) return;
    setDb({ ...db, rows: [...left.slice(0, to), it, ...left.slice(to)] });
    setTold(`Row moved to place ${to + 1} of ${db.rows.length}.`);
    void send(inOrder(async () => teamApi.moveRow(id, await sid(row), before && await sid(before))));
  };
  /** Dropped between two rows on the screen: with a filter on, right after the row above it. */
  const dropRow = (row: string, before: string | null) => {
    if (before === null && db) before = db.rows[db.rows.indexOf(rows[rows.length - 1]) + 1]?.id ?? null;
    moveRow(row, before);
  };
  const shiftRow = (row: string, by: number) => {
    if (sort) { say('The rows are sorted. Stop sorting to move them.', undefined); return; }
    const l = rows.map((r) => r.id), i = l.indexOf(row), j = Math.max(0, Math.min(l.length - 1, i + by));
    if (i < 0 || i === j) return;
    if (j > i) dropRow(row, l[j + 1] ?? null); else moveRow(row, l[j]);
  };

  // ---- columns
  const moveCol = (col: string, before: string | null) => {
    if (!db || col === before) return;
    const it = db.columns.find((c) => c.id === col), left = db.columns.filter((c) => c.id !== col), to = before === null ? left.length : left.findIndex((c) => c.id === before);
    if (!it || to < 0 || db.columns.indexOf(it) === to) return;
    setDb({ ...db, columns: [...left.slice(0, to), it, ...left.slice(to)] });
    setTold(`Column ${it.name} moved to place ${to + 1} of ${db.columns.length}.`);
    void send(inOrder(() => teamApi.moveColumn(id, col, before)), (d, r) => {
      const at = (c: Column) => { const i = r.order.indexOf(c.id); return i < 0 ? r.order.length : i; };
      return s.pending > 1 ? d : { ...d, columns: [...d.columns].sort((a, b) => at(a) - at(b)) };
    });
  };
  const shiftCol = (col: string, by: number) => {
    const l = db!.columns.map((c) => c.id), i = l.indexOf(col), j = i + by;
    if (j >= 0 && j < l.length) moveCol(col, by > 0 ? l[j + 1] ?? null : l[j]);
  };

  const grabRow = useDrag({ axis: 'y', box: () => box.current, items: () => rowEls(table.current), drop: dropRow });
  const grabCol = useDrag({ axis: 'x', box: () => table.current?.tHead?.scrollWidth && getComputedStyle(table.current.tHead).display === 'block' ? table.current.tHead : box.current, items: () => [...(table.current?.querySelectorAll<HTMLElement>('th[data-move]') ?? [])], drop: moveCol });

  const does: GridActs = {
    cell: setCell,
    grab: (e, row) => { if (!sort) grabRow(e, row); else if (e.pointerType === 'mouse') say('The rows are sorted. Stop sorting to move them.'); },
    menu: (row, at) => setRowMenu({ row, at }),
  };
  const latest = useRef(does);
  useLayoutEffect(() => { latest.current = does; });
  const [acts] = useState<GridActs>(() => ({ cell: (...a) => latest.current.cell(...a), grab: (...a) => latest.current.grab(...a), menu: (...a) => latest.current.menu(...a) }));

  useKeys({ n: addRow, c: () => addCol.current?.click(), '/': () => filterBox.current?.focus(), 'ctrl+Enter': addRow });

  /** The keys of the table. Enter saves, because the focus leaves the cell. */
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement, td = el.closest<HTMLElement>('td[data-col]'), tr = el.closest<HTMLElement>('tr[data-move]');
    if (e.nativeEvent.isComposing || !tr) return;
    const row = tr.dataset.move!, col = td?.dataset.col ?? null;
    const arrow = e.key.startsWith('Arrow') ? e.key.slice(5) : '';
    if (arrow && e.altKey && e.shiftKey) {
      e.preventDefault();
      el.blur();                                       // saves what was typed
      if (arrow === 'Up' || arrow === 'Down') shiftRow(row, arrow === 'Up' ? -1 : 1); else if (col) shiftCol(col, arrow === 'Left' ? -1 : 1);
      if (col) want.current = { row, col }; else requestAnimationFrame(() => el.focus());
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || !col) return;
    const list = el.matches('select, button'), type = (el as HTMLInputElement).type;
    const by = e.key === 'Enter' && el.tagName !== 'BUTTON' ? (e.shiftKey ? -1 : 1) : (arrow === 'Up' || arrow === 'Down') && !list && type !== 'date' && !e.shiftKey ? (arrow === 'Up' ? -1 : 1) : 0;
    if (!by) return;
    e.preventDefault();
    const all = rowEls(table.current), to = all[all.indexOf(tr) + by]?.querySelector<HTMLElement>(`td[data-col="${CSS.escape(col)}"]`)?.querySelector<HTMLElement>(FIELD);
    el.blur();
    (to ?? el).focus();
    to?.scrollIntoView({ block: 'nearest' });
  };

  const back = <button type="button" className="tm-link tm-back" onClick={onBack}>← Databases</button>;
  if (missing) return <main className="tm-empty"><h1>Not found</h1><p>{missing}</p>{back}</main>;
  if (!db) return <main className="tm-main">{back}<div className="tm-skeleton" aria-label="Loading">{[0, 1, 2, 3, 4].map((i) => <i key={i} />)}</div></main>;
  const shared = [db.owner, ...db.access];
  const places = rowMenu ? rows.findIndex((r) => r.id === rowMenu.row) : -1;
  const doRow = (f: () => void) => { setRowMenu(null); f(); };

  return (
    <main className="tm-main">
      {back}
      <div className="tm-head">
        <Title key={db.name} name={db.name} editable={db.can_manage} onSave={(name) => void send(teamApi.editDatabase(id, { name }), (d) => ({ ...d, name })).then(onChanged)} />
        <div className="tm-head-actions">
          <span className="tm-avatars" aria-label={`${shared.length} with access`}>{shared.slice(0, 5).map((e) => <Avatar key={e} email={e} people={team.people} />)}{shared.length > 5 && <small>+{shared.length - 5}</small>}</span>
          <input ref={filterBox} type="search" className="tm-input tm-filter" placeholder="Filter rows" aria-label="Filter rows" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {sort && <button type="button" className="tm-btn" onClick={() => setSort(null)}>Stop sorting</button>}
          {db.can_manage && <button type="button" className="tm-btn" onClick={() => setDialog('share')}>Share</button>}
          {db.can_manage && <button type="button" className="tm-btn tm-danger" onClick={() => setDialog('delete')}>Delete</button>}
        </div>
      </div>
      <div className="tm-grid" ref={box}>
        <table className="tm-table" ref={table} onKeyDown={keys}>
          <thead><tr>
            <th className="tm-gutter"><span className="tm-sr">Move</span></th>
            {db.columns.map((c) => (
              <th key={c.id} scope="col" data-move={c.id} aria-sort={sort?.col === c.id ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                <button type="button" onClick={(e) => setMenu({ at: e.currentTarget, col: c })} aria-haspopup="dialog" title={`${c.name}: ${TYPES[c.type]}. Drag to move.`}
                  onPointerDown={(e) => { if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('.tm-grip')) grabCol(e, c.id); }}
                  onKeyDown={(e) => {
                    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
                    if (by && e.altKey && e.shiftKey) { e.preventDefault(); shiftCol(c.id, by); const b = e.currentTarget; requestAnimationFrame(() => b.focus()); }
                  }}>
                  <span>{c.name}<i className="tm-grip" aria-hidden="true">⋮⋮</i></span><small>{TYPES[c.type]}{sort?.col === c.id && (sort.dir === 1 ? ' ↑' : ' ↓')}</small>
                </button>
              </th>
            ))}
            <th className="tm-addcol"><button ref={addCol} type="button" aria-haspopup="dialog" onClick={(e) => setMenu({ at: e.currentTarget, col: null })}>+ Column</button></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => <GridRow key={r.id} r={r} columns={db.columns} team={team} acts={acts} />)}
          </tbody>
        </table>
        {!rows.length && <p className="tm-hint tm-norows">{db.rows.length ? 'No row matches the filter.' : 'No rows yet.'}</p>}
        <button type="button" className="tm-addrow" onClick={addRow}>+ New row <Keys of="n" /></button>
      </div>
      <p className="tm-sr" role="status">{told}</p>

      {rowMenu && places >= 0 && (
        <Popover key={rowMenu.row} anchor={rowMenu.at} label="Row" onClose={() => setRowMenu(null)}>
          <div className="tm-options">
            {sort ? <button type="button" onClick={() => doRow(() => setSort(null))}><span>Stop sorting to move rows</span></button> : (
              <>
                <button type="button" disabled={places === 0} onClick={() => doRow(() => shiftRow(rowMenu.row, -1))}><span>Move up</span><Keys of="alt+shift+ArrowUp" /></button>
                <button type="button" disabled={places === rows.length - 1} onClick={() => doRow(() => shiftRow(rowMenu.row, 1))}><span>Move down</span><Keys of="alt+shift+ArrowDown" /></button>
                <button type="button" disabled={places === 0} onClick={() => doRow(() => shiftRow(rowMenu.row, -rows.length))}><span>Move to the top</span></button>
                <button type="button" disabled={places === rows.length - 1} onClick={() => doRow(() => shiftRow(rowMenu.row, rows.length))}><span>Move to the bottom</span></button>
              </>
            )}
            <button type="button" className="tm-red" onClick={() => doRow(() => removeRow(rowMenu.row))}><span>Delete row</span></button>
          </div>
        </Popover>
      )}
      {menu && (
        <Popover key={menu.col?.id ?? 'new'} anchor={menu.at} label={menu.col ? `Column ${menu.col.name}` : 'New column'} onClose={() => setMenu(null)}>
          <ColumnForm col={menu.col} sort={menu.col && sort?.col === menu.col.id ? sort.dir : 0}
            place={menu.col ? { first: db.columns[0].id === menu.col.id, last: db.columns[db.columns.length - 1].id === menu.col.id } : null} onMove={(by) => shiftCol(menu.col!.id, by)}
            onSort={(dir) => { setSort(dir && menu.col ? { col: menu.col.id, dir } : null); setMenu(null); }}
            onDelete={() => { const c = menu.col!; if (!confirm(`Delete the column "${c.name}" and everything in it?`)) return; setMenu(null); void send(teamApi.deleteColumn(id, c.id), (d) => ({ ...d, columns: d.columns.filter((x) => x.id !== c.id) })); }}
            onSave={async (name, type, options) => {
              const c = menu.col;
              const ok = c ? await send(teamApi.editColumn(id, c.id, { name, ...(hasOptions(c.type) ? { options } : {}) }), (d, n) => ({ ...d, columns: d.columns.map((x) => (x.id === n.id ? n : x)) }))
                : await send(teamApi.addColumn(id, { name, type, options }), (d, n) => ({ ...d, columns: [...d.columns, n] }));
              if (ok) setMenu(null);
            }} />
        </Popover>
      )}
      {dialog === 'share' && <ShareDialog db={db} team={team} onClose={() => setDialog(null)} onSave={async (access) => {
        if (await send(teamApi.editDatabase(id, { access }), (d, r) => ({ ...d, access: r.access }))) { setDialog(null); onChanged(); }
      }} />}
      {dialog === 'delete' && (
        <Dialog title="Delete this database?" onClose={() => setDialog(null)}>
          <p>“{db.name}” and its {db.rows.length} rows will be deleted for everyone. This cannot be undone.</p>
          <div className="tm-actions"><button type="button" className="tm-btn" onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className="tm-btn tm-danger" onClick={() => void send(teamApi.deleteDatabase(id)).then((ok) => { if (ok) { seen.delete(id); onGone(); } })}>Delete database</button></div>
        </Dialog>
      )}
    </main>
  );
}

const GridRow = memo(function GridRow({ r, columns, team, acts }: { r: Row; columns: Column[]; team: People; acts: GridActs }) {
  return (
    <tr data-move={r.id}>
      <td className="tm-gutter"><button type="button" className="tm-handle" aria-label="Move or delete this row" aria-haspopup="dialog" title="Drag to move. Click for more." onPointerDown={(e) => acts.grab(e, r.id)} onClick={(e) => acts.menu(r.id, e.currentTarget)}>⋮⋮</button></td>
      {columns.map((c) => <td key={c.id} data-col={c.id} data-label={c.name}><Cell col={c} value={r.cells[c.id] ?? null} team={team} onSave={(v) => acts.cell(r.id, c.id, v)} /></td>)}
      <td className="tm-rowend" />
    </tr>
  );
});

function Title({ name, editable, onSave }: { name: string; editable: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(name);
  if (!editable) return <h1 className="tm-title">{name}</h1>;
  const save = () => { const t = v.trim(); if (!t) setV(name); else if (t !== name) onSave(t); };
  return <h1 className="tm-title"><input aria-label="Database name" value={v} maxLength={120} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></h1>;
}

function ShareDialog({ db, team, onClose, onSave }: { db: Database; team: People; onClose: () => void; onSave: (access: string[]) => void }) {
  const [access, setAccess] = useState(db.access);
  return (
    <Dialog title={`Share “${db.name}”`} onClose={onClose}>
      <div className="tm-form">
        <PeoplePicker people={team.people} value={access} onChange={setAccess} exclude={db.owner} />
        <p className="tm-hint">{db.owner === team.me ? 'You' : personName(team.people, db.owner)} and the admin always have access. Everyone here can edit the rows and columns.</p>
        <div className="tm-actions"><button type="button" className="tm-btn" onClick={onClose}>Cancel</button><button type="button" className="tm-btn tm-dark" onClick={() => onSave(access)}>Save access</button></div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ a column's menu
function ColumnForm({ col, sort, place, onMove, onSort, onSave, onDelete }: {
  col: Column | null; place: { first: boolean; last: boolean } | null; onMove: (by: -1 | 1) => void; sort: 0 | 1 | -1; onSort: (dir: 0 | 1 | -1) => void;
  onSave: (name: string, type: ColumnType, options: OptionDraft[]) => Promise<void>; onDelete: () => void;
}) {
  const [name, setName] = useState(col?.name ?? '');
  const [type, setType] = useState<ColumnType>(col?.type ?? 'text');
  const [options, setOptions] = useState<OptionDraft[]>(col?.options ?? []);
  const [busy, setBusy] = useState(false);
  const change = (i: number, o: Partial<OptionDraft>) => setOptions((l) => l.map((x, j) => (j === i ? { ...x, ...o } : x)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    void onSave(name, type, hasOptions(type) ? options.filter((o) => o.name.trim()) : []).finally(() => setBusy(false));
  };
  return (
    <form className="tm-form" onSubmit={submit}>
      <label className="tm-field"><span>Column name</span><input className="tm-input" value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} /></label>
      {!col && <label className="tm-field"><span>Type</span>
        <select className="tm-input" value={type} onChange={(e) => setType(e.target.value as ColumnType)}>
          {(Object.keys(TYPES) as ColumnType[]).map((t) => <option key={t} value={t}>{TYPES[t]}</option>)}
        </select></label>}
      {hasOptions(type) && (
        <fieldset className="tm-field"><legend>Options</legend>
          {options.map((o, i) => (
            <div key={i} className="tm-optrow">
              <select aria-label={`Colour of option ${i + 1}`} className="tm-swatch" data-color={o.color} value={o.color} onChange={(e) => change(i, { color: e.target.value as Option['color'] })}>
                {COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input className="tm-input" aria-label={`Option ${i + 1}`} value={o.name} maxLength={80} onChange={(e) => change(i, { name: e.target.value })} />
              <button type="button" className="tm-icon" aria-label={`Remove option ${o.name || i + 1}`} onClick={() => setOptions((l) => l.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          {options.length < 50 && <button type="button" className="tm-link" onClick={() => setOptions((l) => [...l, { name: '', color: COLORS[(l.length + 1) % COLORS.length] }])}>Add option</button>}
          {!col && type === 'status' && !options.length && <p className="tm-hint">Leave empty for Not started, In progress and Done.</p>}
        </fieldset>
      )}
      <div className="tm-actions"><button type="submit" className="tm-btn tm-dark" disabled={busy || !name.trim()}>{col ? 'Save' : 'Add column'}</button></div>
      {place && <div className="tm-menu tm-moves">
        <button type="button" className="tm-btn" disabled={place.first} onClick={() => onMove(-1)}>← Move left</button>
        <button type="button" className="tm-btn" disabled={place.last} onClick={() => onMove(1)}>Move right →</button>
      </div>}
      {col && <div className="tm-menu">
        <button type="button" className="tm-link" onClick={() => onSort(sort === 1 ? 0 : 1)}>{sort === 1 ? 'Stop sorting' : 'Sort ascending'}</button>
        <button type="button" className="tm-link" onClick={() => onSort(sort === -1 ? 0 : -1)}>{sort === -1 ? 'Stop sorting' : 'Sort descending'}</button>
        <button type="button" className="tm-link tm-red" onClick={onDelete}>Delete column</button>
      </div>}
    </form>
  );
}

// ------------------------------------------------------------------ cells
function Cell({ col, value, team, onSave }: { col: Column; value: CellValue; team: People; onSave: (v: CellValue) => void }) {
  switch (col.type) {
    case 'checkbox':
      return <input type="checkbox" className="tm-box" aria-label={col.name} checked={value === true} onChange={(e) => onSave(e.target.checked)} />;
    case 'select': case 'status': {
      const o = col.options?.find((x) => x.id === value);
      return (
        <select className="tm-pill" data-color={o?.color} aria-label={col.name} value={o?.id ?? ''} onChange={(e) => onSave(e.target.value || null)}>
          <option value="" />{col.options?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      );
    }
    case 'multi_select': case 'person':
      return <ListCell col={col} value={Array.isArray(value) ? value : []} team={team} onSave={onSave} />;
    default:
      return <TextCell col={col} value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''} onSave={onSave} />;
  }
}

/** Text, number, date, link and email: typed in place, saved when the cell is left. Escape puts the old value back. */
function TextCell({ col, value, onSave }: { col: Column; value: string; onSave: (v: CellValue) => void }) {
  const [draft, setDraft] = useState<string | null>(null);      // null: not being edited, shows the saved value
  const drop = useRef(false);
  const input = { number: 'number', date: 'date', email: 'email', url: 'url' }[col.type as string] ?? 'text';
  const save = () => {
    const d = draft?.trim();
    setDraft(null);
    if (drop.current || d === undefined || d === value) { drop.current = false; return; }
    onSave(d === '' ? null : col.type === 'number' ? Number(d) : d);
  };
  const href = col.type === 'url' && /^https?:\/\//i.test(value) ? value : col.type === 'email' && value ? `mailto:${value}` : '';
  return (
    <div className="tm-textcell">
      <input type={input} step="any" data-empty={(draft ?? value) === '' || undefined} aria-label={col.name} title={value.length > 24 ? value : undefined} value={draft ?? value} maxLength={col.type === 'text' ? 5000 : 2000}
        max={col.type === 'date' ? '2200-12-31' : undefined}
        onChange={(e) => setDraft(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Escape' && draft !== null) { e.preventDefault(); drop.current = true; e.currentTarget.blur(); e.currentTarget.focus(); } }} />
      {href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${value}`}>↗</a>}
    </div>
  );
}

function ListCell({ col, value, team, onSave }: { col: Column; value: string[]; team: People; onSave: (v: CellValue) => void }) {
  const [at, setAt] = useState<HTMLElement | null>(null);
  const person = col.type === 'person';
  const known = person ? value : value.filter((v) => col.options?.some((o) => o.id === v));
  const save = (v: string[]) => onSave(v.length ? v : null);
  return (
    <>
      <button type="button" className="tm-listcell" aria-label={`${col.name}: ${plain(col, known, team) || 'empty'}`} aria-haspopup="dialog" onClick={(e) => setAt(at ? null : e.currentTarget)}>
        {known.map((v) => {
          if (person) return <Avatar key={v} email={v} people={team.people} />;
          const o = col.options!.find((x) => x.id === v)!;
          return <span key={v} className="tm-chip" data-color={o.color}>{o.name}</span>;
        })}
      </button>
      {at && <Popover anchor={at} label={col.name} onClose={() => setAt(null)}>
        {person ? <PeoplePicker people={team.people} value={value} onChange={save} /> : (
          <div className="tm-people-list">
            {col.options?.map((o) => (
              <label key={o.id} className="tm-check"><input type="checkbox" checked={known.includes(o.id)} onChange={() => save(known.includes(o.id) ? known.filter((x) => x !== o.id) : [...known, o.id])} />
                <span className="tm-chip" data-color={o.color}>{o.name}</span></label>
            ))}
            {!col.options?.length && <p className="tm-hint">Add options from the column’s header.</p>}
          </div>
        )}
      </Popover>}
    </>
  );
}
