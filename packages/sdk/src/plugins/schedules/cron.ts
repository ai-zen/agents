export interface CronSpec {
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly daysOfMonth: readonly number[];
  readonly months: readonly number[];
  readonly daysOfWeek: ReadonlySet<number>;
  readonly domRestricted: boolean;
  readonly dowRestricted: boolean;
}

const FIELDS = [
  { min: 0, max: 59, name: "minute" },
  { min: 0, max: 23, name: "hour" },
  { min: 1, max: 31, name: "day-of-month" },
  { min: 1, max: 12, name: "month" },
  { min: 0, max: 7, name: "day-of-week" },
] as const;

const MAX_SEARCH_DAYS = 366 * 8;

export function parseCron(expr: string): CronSpec {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron expression must have 5 fields, got ${parts.length}`);
  }
  const values = parts.map((raw, at) => {
    const field = FIELDS[at]!;
    return expandField(raw, field.min, field.max, at === 4, field.name);
  });
  return {
    minutes: values[0]!,
    hours: values[1]!,
    daysOfMonth: values[2]!,
    months: values[3]!,
    daysOfWeek: new Set(values[4]!),
    domRestricted: parts[2] !== "*",
    dowRestricted: parts[4] !== "*",
  };
}

export function validateTimezone(tz: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
  } catch {
    throw new Error(`unknown timezone: ${tz}`);
  }
}

export function nextCronTime(expr: string, tz: string, afterMs: number): number | null {
  validateTimezone(tz);
  const spec = parseCron(expr);
  const formatter = cronFormatter(tz);
  const start = partsAt(formatter, afterMs);
  let y = start.year;
  let mo = start.month;
  let d = start.day;

  for (let day = 0; day < MAX_SEARCH_DAYS; day += 1) {
    if (spec.months.includes(mo) && dayMatches(spec, y, mo, d)) {
      for (const hour of spec.hours) {
        for (const minute of spec.minutes) {
          for (const candidate of candidatesForLocal(formatter, y, mo, d, hour, minute)) {
            if (candidate > afterMs) return candidate;
          }
        }
      }
    }
    const next = new Date(Date.UTC(y, mo - 1, d + 1));
    y = next.getUTCFullYear();
    mo = next.getUTCMonth() + 1;
    d = next.getUTCDate();
  }
  return null;
}

function expandField(
  raw: string,
  min: number,
  max: number,
  isDow: boolean,
  name: string,
): number[] {
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    if (part === "") throw new Error(`empty part in cron ${name} field: ${raw}`);
    const slash = part.split("/");
    if (slash.length > 2) throw new Error(`invalid step in cron ${name} field: ${part}`);
    const [rangePart, stepPart] = slash;
    const step = stepPart === undefined ? 1 : strictInt(stepPart, `cron ${name} step`);
    if (step <= 0) throw new Error(`cron ${name} step must be positive: ${part}`);

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart!.includes("-")) {
      const bounds = rangePart!.split("-");
      if (bounds.length !== 2) throw new Error(`invalid range in cron ${name} field: ${part}`);
      start = strictInt(bounds[0]!, `cron ${name} range start`);
      end = strictInt(bounds[1]!, `cron ${name} range end`);
    } else {
      start = strictInt(rangePart!, `cron ${name} value`);
      end = stepPart === undefined ? start : max;
    }

    if (start < min || end > max || start > end) {
      throw new Error(`cron ${name} value out of range: ${part} (allowed ${min}-${max})`);
    }
    for (let value = start; value <= end; value += step) {
      out.add(isDow ? value % 7 : value);
    }
  }
  if (out.size === 0) throw new Error(`cron ${name} field matches nothing: ${raw}`);
  return [...out].sort((a, b) => a - b);
}

function strictInt(text: string, what: string): number {
  if (!/^\d+$/.test(text)) throw new Error(`${what} must be a number: ${text}`);
  return Number(text);
}

function dayMatches(spec: CronSpec, y: number, mo: number, d: number): boolean {
  const domMatch = spec.daysOfMonth.includes(d);
  const dowMatch = spec.daysOfWeek.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay());
  if (spec.domRestricted && spec.dowRestricted) return domMatch || dowMatch;
  if (spec.domRestricted) return domMatch;
  if (spec.dowRestricted) return dowMatch;
  return true;
}

function cronFormatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

interface LocalParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function partsAt(formatter: Intl.DateTimeFormat, ms: number): LocalParts {
  const fields: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type === "literal") continue;
    fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year ?? 1970,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    hour: (fields.hour ?? 0) % 24,
    minute: fields.minute ?? 0,
    second: fields.second ?? 0,
  };
}

function wallMsOfParts(parts: LocalParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function candidatesForLocal(
  formatter: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number[] {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsets = new Set<number>();
  for (const probe of [
    guess - 36 * 3_600_000,
    guess - 12 * 3_600_000,
    guess,
    guess + 12 * 3_600_000,
    guess + 36 * 3_600_000,
  ]) {
    offsets.add(wallMsOfParts(partsAt(formatter, probe)) - probe);
  }

  const found: number[] = [];
  for (const offset of offsets) {
    const utc = guess - offset;
    const parts = partsAt(formatter, utc);
    if (
      parts.year === year &&
      parts.month === month &&
      parts.day === day &&
      parts.hour === hour &&
      parts.minute === minute
    ) {
      if (!found.includes(utc)) found.push(utc);
    }
  }
  return found.sort((a, b) => a - b);
}
