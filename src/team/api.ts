/** The team pages' slice of the backend API (backend/app/team.py). The backend decides who may see and change what. */
import { API_BASE, request } from '../signin/api';

export type Person = { email: string; name: string };
export type People = { me: string; admin: boolean; people: Person[] };

export const COLORS = ['grey', 'green', 'blue', 'yellow', 'orange', 'red', 'purple'] as const;
export type Color = (typeof COLORS)[number];
export type Option = { id: string; name: string; color: Color };
export const TYPES = {
  text: 'Text', number: 'Number', select: 'Dropdown', multi_select: 'Multi-select', status: 'Status', date: 'Date',
  checkbox: 'Checkbox', url: 'Link', email: 'Email', person: 'Person',
} as const;
export type ColumnType = keyof typeof TYPES;
export const hasOptions = (t: ColumnType) => t === 'select' || t === 'multi_select' || t === 'status';
export type Column = { id: string; name: string; type: ColumnType; options?: Option[] };
export type CellValue = string | number | boolean | string[] | null;
export type Row = { id: string; cells: Record<string, CellValue> };
export type DatabaseItem = { id: string; name: string; owner: string; updated_at: string; rows: number; access: string[] };
export type Database = { id: string; name: string; owner: string; access: string[]; can_manage: boolean; columns: Column[]; rows: Row[] };
/** An option being edited: a new one has no id yet. */
export type OptionDraft = { id?: string; name: string; color: Color };

export type Status = 'todo' | 'doing' | 'done';
export type Priority = 'low' | 'medium' | 'high';
export type Check = { text: string; done: boolean };
export type TaskFields = {
  title: string; notes: string; status: Status; priority: Priority; due: string | null; due_time: string | null; tz: string;
  checklist: Check[]; everyone: boolean; assignees: string[];
};
export type Task = TaskFields & { id: string; created_by: string; created_at: string; updated_at: string; can_edit: boolean };
export type CalEvent = { id: string; title: string; start: string; end: string; all_day: boolean; url: string | null };

/** What was last read, so a page opens with it at once and then reads again. Kept for this tab only, and emptied at
 *  sign-out or when the session is refused. */
const CACHE = 'vallix.team:';
export const cache = {
  get<T>(key: string): T | null { try { return JSON.parse(sessionStorage.getItem(CACHE + key) ?? 'null') as T | null; } catch { return null; } },
  set(key: string, v: unknown) { try { sessionStorage.setItem(CACHE + key, JSON.stringify(v)); } catch { /* full or refused: the page only opens slower */ } },
  clear() { try { for (const k of Object.keys(sessionStorage)) if (k.startsWith(CACHE)) sessionStorage.removeItem(k); } catch { /* as above */ } },
};

const get = async <T>(path: string) => (await request('/api/team' + path)).json() as Promise<T>;
/** `last`: may be sent as the page is being left, so the browser must finish it. */
async function post<T = void>(path: string, body: unknown = {}, last = false): Promise<T> {
  const r = await request('/api/team' + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, keepalive: last });
  return (r.status === 204 ? undefined : await r.json()) as T;
}

export const teamApi = {
  people: () => get<People>('/people'),

  databases: (q = '', person = '') => get<{ databases: DatabaseItem[] }>(`/databases?${new URLSearchParams({ q, person })}`).then((r) => r.databases),
  database: (id: string) => get<Database>(`/databases/${id}`),
  createDatabase: (name: string, access: string[]) => post<{ id: string }>('/databases', { name, access }),
  editDatabase: (id: string, change: { name?: string; access?: string[] }) => post<{ access: string[] }>(`/databases/${id}`, change),
  deleteDatabase: (id: string) => post(`/databases/${id}/delete`),
  addColumn: (id: string, c: { name: string; type: ColumnType; options: OptionDraft[] }) => post<Column>(`/databases/${id}/columns`, c),
  editColumn: (id: string, col: string, c: { name?: string; options?: OptionDraft[] }) => post<Column>(`/databases/${id}/columns/${col}`, c),
  /** `before`: the column or row it goes in front of, null for the end. */
  moveColumn: (id: string, col: string, before: string | null) => post<{ order: string[] }>(`/databases/${id}/columns/${col}/move`, { before }),
  moveRow: (id: string, row: string, before: string | null) => post(`/databases/${id}/rows/${row}/move`, { before }),
  deleteColumn: (id: string, col: string) => post(`/databases/${id}/columns/${col}/delete`),
  addRow: (id: string) => post<Row>(`/databases/${id}/rows`),
  editRow: (id: string, row: string, cells: Record<string, CellValue>) => post<Row>(`/databases/${id}/rows/${row}`, { cells }),
  deleteRow: (id: string, row: string) => post(`/databases/${id}/rows/${row}/delete`, {}, true),

  tasks: () => get<{ tasks: Task[] }>('/tasks').then((r) => r.tasks),
  createTask: (t: TaskFields) => post<Task>('/tasks', t),
  editTask: (id: string, t: Partial<TaskFields>) => post<Task>(`/tasks/${id}`, t),
  deleteTask: (id: string) => post(`/tasks/${id}/delete`, {}, true),

  calendar: (from: string, to: string) => get<{ connected: boolean; events: CalEvent[] }>(`/calendar?${new URLSearchParams({ from, to })}`),
  syncCalendar: () => post<{ failed: number }>('/calendar/sync'),
  disconnectCalendar: () => post('/calendar/disconnect'),
};

/** Connecting a calendar is a full-page navigation to Google and back to /task?calendar=<outcome>. */
export const connectCalendarUrl = `${API_BASE}/auth/google/calendar`;
