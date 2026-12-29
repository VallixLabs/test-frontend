import { day, iso, nextMonday, plus } from './days';

/** Reads a typed day and time: "fri 3pm", "in 2 weeks", "12 jan at 9:30". */
export type When = { due: string; due_time: string | null };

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
export function readWhen(line: string, today: string, now: string): When | null {
  let rest = ` ${line.replace(/\s+/g, ' ')} `;
  const take = <T,>(rules: Rule<T>[], lead: string): T | null => {
    for (const [re, value] of rules) {
      for (const m of rest.matchAll(new RegExp(`(?<=\\s)(?:${lead})?(?:${re.source})(?=[\\s,.;!?])`, 'gi'))) {
        const v = value(m[0].match(new RegExp(`(?:${re.source})$`, 'i'))!);
        if (v === null) continue;
        rest = rest.slice(0, m.index) + rest.slice(m.index + m[0].length);
        return v;
      }
    }
    return null;
  };
  const due_time = take(TIME, 'at |by ');
  const due = take(dateRules(today), 'on |by |due ');
  return due ? { due, due_time } : due_time ? { due: nextAt(due_time, today, now), due_time } : null;
}
/** A time alone means the next time the clock shows it. */
export const nextAt = (time: string, today: string, now: string) => (time > now ? today : plus(today, 1));
