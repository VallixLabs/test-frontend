import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';

import { ApiError } from '../signin/api';
import { usePageMeta } from '../site/seo';
import { COLORS, hasOptions, teamApi, TYPES, type CellValue, type Column, type ColumnType, type Database, type DatabaseItem, type Option, type OptionDraft, type People, type Row } from './api';
import { Avatar, Dialog, errorText, PeoplePicker, personName, Popover, TeamPage, useEvery } from './ui';

/**
 * The tracker: databases with typed columns, each open to its owner, the people it is shared with and the admin.
 * Left: the databases this person can open, with a search by name and by person. Right: the open one (?db=<id>) as
 * a table edited in place; every cell is saved on its own when it is left. The page reads the database again every
 * 15 seconds, so other people's changes appear.
 */
export default function TrackerPage() {
  usePageMeta('/tracker');
  return <TeamPage path="/tracker">{(team, onError) => <Tracker team={team} onError={onError} />}</TeamPage>;
}

type Fail = (e: unknown) => void;

function Tracker({ team, onError }: { team: People; onError: Fail }) {
  const [params, setParams] = useSearchParams();
  const open = params.get('db');
  const [list, setList] = useState<DatabaseItem[] | null>(null);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState({ q: '', person: '' });
  const [creating, setCreating] = useState(false);

  const latest = useRef(0);
  const load = useCallback(() => {
    const n = ++latest.current;
    teamApi.databases(search.q, search.person).then((l) => { if (n === latest.current) setList(l); }).catch(onError);
  }, [search, onError]);
  useEffect(load, [load]);
  useEvery(30_000, load);

  const go = useCallback((id: string | null) => setParams(id ? { db: id } : {}), [setParams]);
  const submit = (e: FormEvent) => { e.preventDefault(); setSearch((s) => ({ ...s, q: draft.trim() })); };
  const searching = !!(search.q || search.person);

  return (
    <div className="tm-split">
      <aside className="tm-side">
        <button type="button" className="tm-btn tm-dark" onClick={() => setCreating(true)}>New database</button>
        <form className="tm-search" role="search" onSubmit={submit}>
          <input type="search" className="tm-input" placeholder="Database name" aria-label="Database name" maxLength={200} value={draft}
            onChange={(e) => { setDraft(e.target.value); if (!e.target.value) setSearch((s) => ({ ...s, q: '' })); }} />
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
      </aside>
      {open ? <DatabaseView key={open} id={open} team={team} onError={onError} onChanged={load} onGone={() => { go(null); load(); }} /> : (
        <main className="tm-empty"><h1>Choose a database</h1><p>Open one from the list, or make a new one and choose who can use it.</p></main>
      )}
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

function DatabaseView({ id, team, onError, onChanged, onGone }: { id: string; team: People; onError: Fail; onChanged: () => void; onGone: () => void }) {
  const [db, setDb] = useState<Database | null>(null);
  const [missing, setMissing] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<Sort>(null);
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const [menu, setMenu] = useState<{ at: HTMLElement; col: Column | null } | null>(null);

  // A reading that began before a change was made would undo it on the page: it is dropped.
  const changes = useRef(0);
  const load = useCallback(() => {
    const n = changes.current;
    teamApi.database(id).then((d) => { if (n === changes.current) setDb(d); }).catch((e) => {
      if (e instanceof ApiError && e.status === 404) setMissing('This database does not exist, or you do not have access to it.');
      else onError(e);
    });
  }, [id, onError]);
  useEffect(load, [load]);
  useEvery(15_000, load);

  /** Send a change; on failure say why and show what the server has. */
  const send = useCallback(async <T,>(call: Promise<T>, apply?: (d: Database, r: T) => Database): Promise<boolean> => {
    changes.current++;
    try {
      const r = await call;
      changes.current++;
      if (apply) setDb((d) => d && apply(d, r));
      return true;
    } catch (e) {
      changes.current++;
      onError(e); load();
      return false;
    }
  }, [load, onError]);

  const setCell = useCallback((row: string, col: string, v: CellValue) => {
    setDb((d) => d && { ...d, rows: d.rows.map((r) => (r.id === row ? { ...r, cells: { ...r.cells, [col]: v } } : r)) });
    void send(teamApi.editRow(id, row, { [col]: v }), (d, s) => ({
      ...d, rows: d.rows.map((r) => (r.id === row ? { ...r, cells: { ...r.cells, [col]: s.cells[col] ?? null } } : r)),
    }));
  }, [id, send]);

  const rows = useMemo(() => {
    if (!db) return [];
    const s = filter.trim().toLowerCase();
    const out = s ? db.rows.filter((r) => db.columns.some((c) => plain(c, r.cells[c.id], team).toLowerCase().includes(s))) : db.rows;
    const c = sort && db.columns.find((x) => x.id === sort.col);
    if (!c) return out;
    const empty = (r: Row) => { const v = r.cells[c.id]; return v === undefined || v === null; };
    return [...out].sort((a, b) => (Number(empty(a)) - Number(empty(b))) || compare(c, a, b, team) * sort.dir);   // empty cells last
  }, [db, filter, sort, team]);

  if (missing) return <main className="tm-empty"><h1>Not found</h1><p>{missing}</p></main>;
  if (!db) return <main className="tm-empty"><p>Loading…</p></main>;

  const addRow = () => { setFilter(''); void send(teamApi.addRow(id), (d, r) => ({ ...d, rows: [...d.rows, r] })).then(onChanged); };
  const removeRow = (r: Row) => {
    if (Object.keys(r.cells).length && !confirm('Delete this row?')) return;
    void send(teamApi.deleteRow(id, r.id), (d) => ({ ...d, rows: d.rows.filter((x) => x.id !== r.id) })).then(onChanged);
  };
  const shared = [db.owner, ...db.access];

  return (
    <main className="tm-main">
      <div className="tm-head">
        <Title key={db.name} name={db.name} editable={db.can_manage} onSave={(name) => void send(teamApi.editDatabase(id, { name }), (d) => ({ ...d, name })).then(onChanged)} />
        <div className="tm-head-actions">
          <span className="tm-avatars" aria-label={`${shared.length} with access`}>{shared.slice(0, 5).map((e) => <Avatar key={e} email={e} people={team.people} />)}{shared.length > 5 && <small>+{shared.length - 5}</small>}</span>
          <input type="search" className="tm-input tm-filter" placeholder="Filter rows" aria-label="Filter rows" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {db.can_manage && <button type="button" className="tm-btn" onClick={() => setDialog('share')}>Share</button>}
          {db.can_manage && <button type="button" className="tm-btn tm-danger" onClick={() => setDialog('delete')}>Delete</button>}
        </div>
      </div>
      <div className="tm-grid">
        <table className="tm-table">
          <thead><tr>
            {db.columns.map((c) => (
              <th key={c.id} scope="col" aria-sort={sort?.col === c.id ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                <button type="button" onClick={(e) => setMenu({ at: e.currentTarget, col: c })} aria-haspopup="dialog" title={`${c.name}: ${TYPES[c.type]}`}>
                  <span>{c.name}</span><small>{TYPES[c.type]}{sort?.col === c.id && (sort.dir === 1 ? ' ↑' : ' ↓')}</small>
                </button>
              </th>
            ))}
            <th className="tm-addcol"><button type="button" aria-haspopup="dialog" onClick={(e) => setMenu({ at: e.currentTarget, col: null })}>+ Column</button></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {db.columns.map((c) => <td key={c.id}><Cell col={c} value={r.cells[c.id] ?? null} team={team} onSave={(v) => setCell(r.id, c.id, v)} /></td>)}
                <td className="tm-rowend"><button type="button" className="tm-icon" aria-label="Delete row" onClick={() => removeRow(r)}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="tm-hint tm-norows">{db.rows.length ? 'No row matches the filter.' : 'No rows yet.'}</p>}
        <button type="button" className="tm-addrow" onClick={addRow}>+ New row</button>
      </div>

      {menu && (
        <Popover key={menu.col?.id ?? 'new'} anchor={menu.at} label={menu.col ? `Column ${menu.col.name}` : 'New column'} onClose={() => setMenu(null)}>
          <ColumnForm col={menu.col} sort={menu.col && sort?.col === menu.col.id ? sort.dir : 0}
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
            <button type="button" className="tm-btn tm-danger" onClick={() => void send(teamApi.deleteDatabase(id)).then((ok) => { if (ok) onGone(); })}>Delete database</button></div>
        </Dialog>
      )}
    </main>
  );
}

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
function ColumnForm({ col, sort, onSort, onSave, onDelete }: {
  col: Column | null; sort: 0 | 1 | -1; onSort: (dir: 0 | 1 | -1) => void;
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
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { drop.current = true; e.currentTarget.blur(); } }} />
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
