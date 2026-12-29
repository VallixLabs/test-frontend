import type { CalEvent, Task } from './api';

/** Days as local YYYY-MM-DD strings, which compare in order. */
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const day = (s: string) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
export const plus = (s: string, n: number) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
export const showDay = (s: string) => day(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
/** The Monday after `s`. */
export const nextMonday = (s: string) => plus(s, ((8 - day(s).getDay()) % 7) || 7);
export const dueText = (due: string, time: string | null, today: string) =>
  (due === today ? 'Today' : due === plus(today, 1) ? 'Tomorrow' : due === plus(today, -1) ? 'Yesterday' : showDay(due)) + (time ? `, ${time}` : '');

/** The days an event covers (Google's end day of an all-day event is the day after it). */
const eventDays = (e: CalEvent): [string, string] => (e.all_day ? [e.start, plus(e.end, -1)] : [iso(new Date(e.start)), iso(new Date(e.end))]);
export const eventOn = (e: CalEvent, d: string) => { const [a, b] = eventDays(e); return a <= d && d <= (b < a ? a : b); };
export const eventTime = (e: CalEvent) => (e.all_day ? 'All day' : new Date(e.start).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));

/** The list's sections, in order. */
export const GROUPS = ['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'No date', 'Done'] as const;
export function groupOf(t: Task, today: string): (typeof GROUPS)[number] {
  if (t.status === 'done') return 'Done';
  if (!t.due) return 'No date';
  if (t.due < today) return 'Overdue';
  if (t.due === today) return 'Today';
  if (t.due === plus(today, 1)) return 'Tomorrow';
  return t.due <= plus(today, 7) ? 'Next 7 days' : 'Later';
}
