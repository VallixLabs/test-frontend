import type { Person, Priority } from './api';
import { day, iso, nextMonday, plus } from './days';

/**
 * Reads one typed line into a task: "Send the deck fri 3pm p1 @bob" is due on Friday at 15:00, high, for Bob, and
 * called "Send the deck". What was read is returned with its words, so the page can show it and the person can turn a
 * reading off (`ignore`), which leaves the words in the title.
 */
export type Reading = { words: string };
export type Quick = {
  title: string;
  date: (Reading & { due: string }) | null;
  time: (Reading & { due_time: string }) | null;
  priority: (Reading & { priority: Priority }) | null;
  everyone: boolean; assignees: string[];
};

const DAYS = ['sun(?:day)?', 'mon(?:day)?', 'tue(?:s|sday)?', 'wed(?:nesday)?', 'thu(?:rs?|rsday)?', 'fri(?:day)?', 'sat(?:urday)?'];
const MONTHS = ['jan(?:uary)?', 'feb(?:ruary)?', 'mar(?:ch)?', 'apr(?:il)?', 'may', 'june?', 'july?', 'aug(?:ust)?', 'sept?(?:ember)?', 'oct(?:ober)?', 'nov(?:ember)?', 'dec(?:ember)?'];
const nth = (names: string[], s: string) => names.findIndex((n) => new RegExp(`^${n}$`, 'i').test(s));
const month = MONTHS.join('|');

/** A real day, or null (31 February). Without a year: the next time that day comes. */
function dated(y: number | null, m: number, d: number, today: string): string | null {
  const on = (year: number) => { const x = new Date(year, m, d); return x.getMonth() === m && x.getDate() === d ? iso(x) : null; };
  if (y !== null) return y >= 1900 && y <= 2200 ? on(y) : null;
  const from = day(today).getFullYear();
  for (let i = 0; i <= 8; i++) { const s = on(from + i); if (s && s >= today) return s; }     // 8: the next 29 February
  return null;
}

type Rule<T> = [RegExp, (m: RegExpMatchArray) => T | null];
const dateRules = (today: string): Rule<string>[] => [
  [/today|tonight/, () => today],
  [/tomorrow|tmrw?/, () => plus(today, 1)],
  [/next week/, () => nextMonday(today)],
  [/in (\d{1,3}) (day|week)s?/, (m) => plus(today, +m[1] * (m[2].toLowerCase() === 'week' ? 7 : 1))],
  [new RegExp(`(next |this )?(${DAYS.join('|')})`), (m) => {
    const wd = nth(DAYS, m[2]);
    if (m[1]?.toLowerCase().startsWith('next')) return plus(nextMonday(today), (wd + 6) % 7);       // of next week
    return plus(today, ((wd - day(today).getDay() + 7) % 7) || 7);
  }],
  [/(\d{4})-(\d{2})-(\d{2})/, (m) => dated(+m[1], +m[2] - 1, +m[3], today)],
  [new RegExp(`(\\d{1,2})(?:st|nd|rd|th)? (${month})(?:,? (\\d{4}))?`), (m) => dated(m[3] ? +m[3] : null, nth(MONTHS, m[2]), +m[1], today)],
  [new RegExp(`(${month}) (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`), (m) => dated(m[3] ? +m[3] : null, nth(MONTHS, m[1]), +m[2], today)],
];
const clock = (h: number, m: number) => (h < 24 && m < 60 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` : null);
const TIME: Rule<string>[] = [
  [/(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)/, (m) => (+m[1] >= 1 && +m[1] <= 12 ? clock((+m[1] % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0), +(m[2] ?? 0)) : null)],
  [/(\d{1,2}):(\d{2})/, (m) => clock(+m[1], +m[2])],
];
const LEVEL: Record<string, Priority> = { p1: 'high', p2: 'medium', p3: 'low', '!high': 'high', '!medium': 'medium', '!low': 'low' };
const PRIORITY: Rule<Priority>[] = [[/p[123]|!(?:high|medium|low)/, (m) => LEVEL[m[0].toLowerCase()] ?? null]];

/** What is typed after an @ to name a person: the part before the @ of the address, or all of it when two share it. */
export function handleOf(p: Person, people: Person[]): string {
  const local = p.email.split('@')[0];
  return people.filter((x) => x.email.split('@')[0] === local).length > 1 ? p.email : local;
}
export const isAll = (s: string) => /^(all|team|everyone)$/i.test(s);
function personOf(said: string, people: Person[]): Person | null {
  const s = said.toLowerCase();
  const exact = people.find((p) => p.email === s || handleOf(p, people) === s);
  if (exact) return exact;
  const named = people.filter((p) => { const n = p.name.toLowerCase(); return n !== '' && (n.replace(/\s+/g, '') === s || n.split(/\s+/)[0] === s); });
  return named.length === 1 ? named[0] : null;
}

export function readLine(line: string, today: string, now: string, people: Person[], me: string, ignore: ReadonlySet<string> = new Set()): Quick {
  let rest = ` ${line.replace(/\s+/g, ' ')} `;
  const take = <T,>(rules: Rule<T>[], lead = ''): { words: string; value: T } | null => {
    for (const [re, value] of rules) {
      for (const m of rest.matchAll(new RegExp(`(?<=\\s)(?:${lead})?(?:${re.source})(?=[\\s,.;!?])`, 'gi'))) {
        const own = m[0].match(new RegExp(`(?:${re.source})$`, 'i'))!;
        const v = value(own);
        if (v === null || ignore.has(m[0].toLowerCase())) continue;
        rest = rest.slice(0, m.index) + rest.slice(m.index + m[0].length);
        return { words: m[0], value: v };
      }
    }
    return null;
  };
  const p = take(PRIORITY);
  const t = take(TIME, 'at |by ');
  const d = take(dateRules(today), 'on |by |due ');
  let everyone = false;
  const assignees: string[] = [];
  rest = rest.replace(/(?<=\s)@([^\s@,;]+(?:@[^\s@,;]+)?)/g, (all, said: string) => {
    if (isAll(said)) { everyone = true; return ''; }
    const who = said.toLowerCase() === 'me' ? me : personOf(said.replace(/[.!?]+$/, ''), people)?.email;
    if (!who) return all;
    if (!assignees.includes(who)) assignees.push(who);
    return '';
  });
  return {
    title: rest.replace(/\s+/g, ' ').replace(/ ([,.;!?])/g, '$1').trim(),
    // A time alone means the next time the clock shows it.
    date: d ? { words: d.words, due: d.value } : t ? { words: t.words, due: t.value > now ? today : plus(today, 1) } : null,
    time: t && { words: t.words, due_time: t.value },
    priority: p && { words: p.words, priority: p.value },
    everyone, assignees,
  };
}
