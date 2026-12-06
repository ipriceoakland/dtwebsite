import { parseReminder } from "./parse-reminder";

export type ChatReminder = {
  id: number;
  body: string;
  remindAt: number;
  status: "pending" | "sending" | "sent" | "failed" | "cancelled";
};

export type PendingDisambiguation = {
  action: "delete";
  candidates: ChatReminder[];
};

export type ChatContext = {
  reminders: ChatReminder[];
  lastReminderId?: number | null;
  pendingChoice?: PendingDisambiguation | null;
  now?: Date;
};

export type ChatAction =
  | { kind: "create"; body: string; remindAt: number }
  | { kind: "delete"; reminder: ChatReminder }
  | { kind: "disambiguate"; pending: PendingDisambiguation; reply: string }
  | { kind: "reply"; reply: string; tone?: "default" | "error"; clearPending?: boolean };

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const longDateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});

// prefixes and lookup tables for chat commands
const POLITE_PREFIX =
  /^(?:(?:hey(?:\s+delta)?|delta|hi|hello|ok|okay|please|pls|can\s+you|could\s+you|would\s+you|will\s+you)[\s,]+)*/i;

const EXPLICIT_CREATE_LEAD =
  /^(?:remind\s+me|set\s+(?:a\s+|an\s+)?reminder|add\s+(?:a\s+|an\s+)?reminder|create\s+(?:a\s+|an\s+)?reminder|schedule\s+(?:a\s+|an\s+)?reminder|don'?t\s+forget|do\s+not\s+forget|remember\s+to)\b/i;

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  one: 1,
  second: 2,
  two: 2,
  third: 3,
  three: 3,
  fourth: 4,
  four: 4,
  fifth: 5,
  five: 5,
  sixth: 6,
  six: 6,
  seventh: 7,
  seven: 7,
  eighth: 8,
  eight: 8,
  ninth: 9,
  nine: 9,
  tenth: 10,
  ten: 10,
};

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  weds: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

// common words ignored when matching reminder text
const FILLER_WORDS = new Set([
  "my",
  "the",
  "a",
  "an",
  "reminder",
  "reminders",
  "one",
  "ones",
  "to",
  "for",
  "about",
  "please",
  "pls",
  "scheduled",
  "upcoming",
  "pending",
  "that",
  "this",
  "on",
  "at",
  "of",
  "with",
  "as",
  "done",
]);

// date and reply formatting helpers
function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function formatDayLabel(target: Date, now: Date): string {
  if (isSameLocalDay(target, now)) return "Today";
  if (isSameLocalDay(target, addLocalDays(now, 1))) return "Tomorrow";
  return longDateFormat.format(target);
}

function formatWhen(remindAt: number, now: Date): string {
  const target = new Date(remindAt);
  return `${formatDayLabel(target, now)} at ${timeFormat.format(target)}`;
}

// build confirmation text after creating or deleting a reminder
export function formatCreatedReply(body: string, remindAt: number, now = new Date()): string {
  const target = new Date(remindAt);
  const dayLabel = formatDayLabel(target, now);
  const when = `${dayLabel} at ${timeFormat.format(target)}`;
  const prefix = dayLabel === "Today" || dayLabel === "Tomorrow" ? "" : "on ";
  return `Got it — I’ll remind you to “${body}” ${prefix}${when}.`;
}

export function formatDeletedReply(
  reminder: Pick<ChatReminder, "body" | "remindAt">,
  now = new Date(),
): string {
  return `Removed “${reminder.body}” (was set for ${formatWhen(reminder.remindAt, now)}).`;
}

function stripPolitePrefix(text: string): string {
  return text.trim().replace(POLITE_PREFIX, "").trim();
}

// turn replies like "2" or "the second one" into a 1-based index
function parseDisambiguationSelection(text: string): number | null {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/^(?:please\s+|pick\s+|choose\s+|select\s+|remove\s+|delete\s+|cancel\s+)/i, "")
    .replace(/^(?:the\s+|option\s+|number\s+|num\s+)/i, "")
    .replace(/\s+(?:one|please)$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();

  const numMatch = /^#?\s*(\d+)(?:st|nd|rd|th)?$/i.exec(cleaned);
  if (numMatch) {
    return Number(numMatch[1]);
  }
  if (cleaned in ORDINAL_WORDS) {
    return ORDINAL_WORDS[cleaned];
  }
  return null;
}

// resolve follow-up reply when multiple delete matches were shown
function handlePendingChoice(
  trimmed: string,
  pendingChoice: PendingDisambiguation,
  reminders: ChatReminder[],
): ChatAction | null {
  const cancelCandidate = trimmed
    .toLowerCase()
    .replace(/^(?:please\s+)/, "")
    .replace(/(?:\s+please)?[.!?]*$/, "")
    .trim();

  if (
    /^(?:cancel|never\s*mind|no(?:\s+thanks)?|stop|forget\s+it|keep\s+it|none|abort)$/.test(
      cancelCandidate,
    )
  ) {
    return {
      kind: "reply",
      reply: "Okay, I didn’t remove anything.",
      clearPending: true,
    };
  }

  const index = parseDisambiguationSelection(trimmed);
  if (index !== null) {
    if (index >= 1 && index <= pendingChoice.candidates.length) {
      const chosen = pendingChoice.candidates[index - 1];
      const live = reminders.find((r) => r.id === chosen.id);
      if (live && live.status === "pending") {
        return { kind: "delete", reminder: live };
      }
      return {
        kind: "reply",
        reply: "That reminder is no longer pending.",
        clearPending: true,
      };
    }

    return {
      kind: "reply",
      reply: `Reply with a number from 1 to ${pendingChoice.candidates.length}, or “cancel”.`,
      tone: "error",
      clearPending: false,
    };
  }

  return null;
}

// check if user wants to undo the last reminder
function isUndoRequest(withoutPolite: string): boolean {
  const s = withoutPolite.replace(/(?:\s+please)?[.!?]*$/, "").trim();
  if (
    /^undo(?:\s+(?:that|it|this|(?:the\s+|my\s+)?last(?:\s+(?:one|reminder))?))?$/i.test(
      s,
    )
  ) {
    return true;
  }
  return /^(?:cancel|delete|remove|clear|drop|dismiss|unschedule)\s+(?:that|it|this|(?:the|my)\s+last(?:\s+(?:one|reminder))?|last\s+(?:one|reminder))$/i.test(
    s,
  );
}

function formatUndoNonPendingStatus(status: ChatReminder["status"]): string {
  switch (status) {
    case "sending":
      return "is already being sent";
    case "failed":
      return "already failed";
    default:
      return `was already ${status}`;
  }
}

// pull out what reminder the user wants to remove or mark done
function extractDeleteTarget(withoutPolite: string): string | null {
  const s = withoutPolite.replace(/[.!?]+$/, "").trim();

  // "mark <X> done" / "mark <X> as done"
  let m = /^mark\s+(.+?)\s+(?:as\s+)?(?:done|completed?)$/i.exec(s);
  if (m) return m[1].trim();

  m = /^mark\s+(?:as\s+)?(?:done|completed?)(?:\s+(.*))?$/i.exec(s);
  if (m) return (m[1] ?? "").trim();

  // "done with <X>" / "finished <X>" / "complete <X>"
  m = /^(?:done\s+with|finished(?:\s+with)?|complete)(?:\s+(.*))?$/i.exec(s);
  if (m) return (m[1] ?? "").trim();

  // "remove ...", "delete ...", "cancel ...", etc.
  m = /^(?:remove|delete|cancel|clear|drop|dismiss|unschedule|never\s*mind)(?:\s+(.*))?$/i.exec(
    s,
  );
  if (m) return (m[1] ?? "").trim();

  return null;
}

// catch "delete all" style requests so we dont wipe everything
function isBulkDeleteTarget(target: string): boolean {
  const cleaned = target
    .replace(/\s+(?:please|pls)$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  return /^(?:all(?:\s+of)?(?:\s+(?:my|the|pending|upcoming))?(?:\s+(?:today'?s|tomorrow'?s))?(?:\s+(?:reminders?|ones?|them))?(?:\s+(?:for|on)?\s*(?:today|tomorrow))?|everything|every(?:\s+single)?\s+(?:reminder|one))$/i.test(
    cleaned,
  );
}

type DayFilter =
  | { kind: "date"; date: Date; label: string }
  | { kind: "weekday"; weekday: number; label: string };

type TimeFilter = {
  hour: number;
  minute: number | null;
  ambiguous12h: boolean;
};

type ExtractedFilters = {
  dayFilter: DayFilter | null;
  timeFilter: TimeFilter | null;
  queryText: string;
  queryTokens: string[];
};

// strip punctuation and filler words for matching
function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0 && !FILLER_WORDS.has(w));
}

// split a delete query into day filter, time filter, and keywords
function extractFiltersFromTarget(target: string, now: Date): ExtractedFilters {
  let rest = ` ${target} `;
  let dayFilter: DayFilter | null = null;
  let timeFilter: TimeFilter | null = null;

  const blank = (m: RegExpExecArray) => {
    rest =
      rest.slice(0, m.index) +
      " ".repeat(m[0].length) +
      rest.slice(m.index + m[0].length);
  };

  // Day keywords
  let m: RegExpExecArray | null;
  if ((m = /\b(?:on\s+|for\s+)?today(?:['’]s)?\b/i.exec(rest))) {
    dayFilter = { kind: "date", date: now, label: "today" };
    blank(m);
  } else if (
    (m = /\b(?:on\s+|for\s+)?(?:tomorrow|tmrw|tmr|tmw)(?:['’]s)?\b/i.exec(rest))
  ) {
    dayFilter = { kind: "date", date: addLocalDays(now, 1), label: "tomorrow" };
    blank(m);
  } else if (
    (m = /\b(?:(?:on|for|this|next)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)(?:['’]s)?\b/i.exec(
      rest,
    ))
  ) {
    const key = m[1].toLowerCase();
    if (key in WEEKDAY_MAP) {
      const weekday = WEEKDAY_MAP[key];
      dayFilter = {
        kind: "weekday",
        weekday,
        label: WEEKDAY_NAMES[weekday],
      };
      blank(m);
    }
  }

  // Clock times: 4pm, 4:30 pm, 9am, 17:30, at 4, noon, midnight
  if ((m = /(?:\b(?:at|around|for)\s+|@\s*)?\b(noon|midnight)\b/i.exec(rest))) {
    const isNoon = m[1].toLowerCase() === "noon";
    timeFilter = { hour: isNoon ? 12 : 0, minute: 0, ambiguous12h: false };
    blank(m);
  } else if (
    (m = /(?:\b(?:at|around|for)\s+|@\s*)\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?\b/i.exec(
      rest,
    )) ??
    (m = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?\b/i.exec(rest))
  ) {
    const rawHour = Number(m[1]);
    const minute = m[2] !== undefined ? Number(m[2]) : null;
    const isPm = m[3].toLowerCase() === "p";
    if (rawHour >= 1 && rawHour <= 12 && (minute === null || minute <= 59)) {
      timeFilter = {
        hour: (rawHour % 12) + (isPm ? 12 : 0),
        minute,
        ambiguous12h: false,
      };
      blank(m);
    }
  } else if (
    (m = /(?:\b(?:at|around|for)\s+|@\s*)\b(\d{1,2}):(\d{2})\b/i.exec(rest)) ??
    (m = /\b(\d{1,2}):(\d{2})\b/i.exec(rest))
  ) {
    const rawHour = Number(m[1]);
    const minute = Number(m[2]);
    if (rawHour >= 0 && rawHour <= 23 && minute >= 0 && minute <= 59) {
      const explicit24h = rawHour > 12 || rawHour === 0 || m[1].startsWith("0");
      timeFilter = {
        hour: rawHour,
        minute,
        ambiguous12h: !explicit24h && rawHour >= 1 && rawHour <= 12,
      };
      blank(m);
    }
  } else if ((m = /(?:\b(?:at|around|for)\s+|@\s*)(\d{1,2})\b/i.exec(rest))) {
    const rawHour = Number(m[1]);
    if (rawHour >= 0 && rawHour <= 23) {
      timeFilter = {
        hour: rawHour,
        minute: null,
        ambiguous12h: rawHour >= 1 && rawHour <= 12,
      };
      blank(m);
    }
  }

  const queryTokens = normalizeWords(rest);
  const queryText = queryTokens.join(" ");
  return { dayFilter, timeFilter, queryText, queryTokens };
}

// check if a reminder timestamp matches day or time filters
function matchesDayFilter(remindAt: number, filter: DayFilter): boolean {
  const d = new Date(remindAt);
  if (filter.kind === "date") {
    return isSameLocalDay(d, filter.date);
  }
  return d.getDay() === filter.weekday;
}

function matchesTimeFilter(remindAt: number, filter: TimeFilter): boolean {
  const d = new Date(remindAt);
  const h = d.getHours();
  const m = d.getMinutes();

  const hourMatches = filter.ambiguous12h
    ? h === filter.hour % 12 || h === (filter.hour % 12) + 12
    : h === filter.hour;

  if (!hourMatches) return false;
  if (filter.minute !== null && m !== filter.minute) return false;
  return true;
}

type ScoredMatch = {
  reminder: ChatReminder;
  score: number;
};

// rank reminders by how closely they match the query
function scoreReminderMatches(
  reminders: ChatReminder[],
  filters: ExtractedFilters,
): ScoredMatch[] {
  const { dayFilter, timeFilter, queryText, queryTokens } = filters;
  const hasFilters = dayFilter !== null || timeFilter !== null;
  if (!hasFilters && queryTokens.length === 0) {
    return [];
  }

  const results: ScoredMatch[] = [];

  for (const reminder of reminders) {
    if (dayFilter && !matchesDayFilter(reminder.remindAt, dayFilter)) continue;
    if (timeFilter && !matchesTimeFilter(reminder.remindAt, timeFilter)) continue;

    if (queryTokens.length === 0) {
      results.push({ reminder, score: 70 });
      continue;
    }

    const bodyTokens = normalizeWords(reminder.body);
    const normBody = bodyTokens.join(" ");
    const rawBodyLower = reminder.body.toLowerCase();

    if (normBody === queryText || rawBodyLower.trim() === queryText) {
      results.push({ reminder, score: 100 });
      continue;
    }

    // compare query and body words in both directions for fuzzy scoring
    let matchedQueryTokens = 0;
    for (const qt of queryTokens) {
      if (
        bodyTokens.some(
          (bt) => bt === qt || (qt.length >= 3 && bt.includes(qt)),
        )
      ) {
        matchedQueryTokens++;
      }
    }

    let matchedBodyTokens = 0;
    for (const bt of bodyTokens) {
      if (
        queryTokens.some(
          (qt) => bt === qt || (bt.length >= 3 && qt.includes(bt)),
        )
      ) {
        matchedBodyTokens++;
      }
    }

    const bodyCoverage =
      bodyTokens.length > 0 ? matchedBodyTokens / bodyTokens.length : 0;
    const queryCoverage = matchedQueryTokens / queryTokens.length;

    if (normBody.includes(queryText) || rawBodyLower.includes(queryText)) {
      results.push({ reminder, score: 85 + 10 * bodyCoverage });
    } else if (matchedQueryTokens === queryTokens.length) {
      results.push({ reminder, score: 80 + 10 * bodyCoverage });
    } else if (bodyTokens.length > 0 && matchedBodyTokens === bodyTokens.length) {
      results.push({ reminder, score: 70 + 10 * queryCoverage });
    } else if (matchedQueryTokens > 0 && queryCoverage >= 0.5) {
      const denom = Math.max(queryTokens.length, bodyTokens.length);
      results.push({ reminder, score: 20 + 30 * (matchedQueryTokens / denom) });
    }
  }

  results.sort((a, b) => b.score - a.score || a.reminder.remindAt - b.reminder.remindAt);
  return results;
}

// build numbered list asking which match to remove
function formatDisambiguateReply(
  candidates: ChatReminder[],
  totalMatches: number,
  now: Date,
): string {
  const header =
    totalMatches > candidates.length
      ? `I found ${totalMatches} matching reminders (showing the first ${candidates.length}). Which one should I remove?`
      : `I found ${candidates.length} matching reminders. Which one should I remove?`;
  const lines = candidates.map(
    (r, idx) => `${idx + 1}. ${r.body} — ${formatWhen(r.remindAt, now)}`,
  );
  return [header, ...lines, "Reply with a number, or “cancel”."].join("\n");
}

// find matching reminder to delete, or ask user to pick if ambiguous
function handleDeleteIntent(
  target: string,
  reminders: ChatReminder[],
  now: Date,
): ChatAction {
  if (isBulkDeleteTarget(target)) {
    return {
      kind: "reply",
      reply:
        "To avoid deleting things by mistake, remove one reminder at a time—for example, “cancel call Mom” or “remove my 4pm reminder”.",
      clearPending: true,
    };
  }

  const displayTarget = target
    .replace(/\s+(?:please|pls)$/i, "")
    .trim();

  const filters = extractFiltersFromTarget(displayTarget, now);
  const hasSearchCriteria =
    filters.dayFilter !== null ||
    filters.timeFilter !== null ||
    filters.queryTokens.length > 0;

  const pendingReminders = reminders.filter((r) => r.status === "pending");
  const pendingMatches = hasSearchCriteria
    ? scoreReminderMatches(pendingReminders, filters)
    : [];

  if (pendingMatches.length === 1) {
    return { kind: "delete", reminder: pendingMatches[0].reminder };
  }

  // delete top match if clearly ahead, otherwise show numbered choices
  if (pendingMatches.length >= 2) {
    const topScore = pendingMatches[0].score;
    const secondScore = pendingMatches[1].score;
    if (topScore - secondScore >= 15) {
      return { kind: "delete", reminder: pendingMatches[0].reminder };
    }

    const closeMatches = pendingMatches
      .filter((m) => topScore - m.score < 15)
      .map((m) => m.reminder)
      .sort((a, b) => a.remindAt - b.remindAt);
    const candidates = closeMatches.slice(0, 5);
    const pending: PendingDisambiguation = { action: "delete", candidates };
    return {
      kind: "disambiguate",
      pending,
      reply: formatDisambiguateReply(candidates, closeMatches.length, now),
    };
  }

  // 0 pending matches: check if a non-pending reminder matches the query
  if (hasSearchCriteria) {
    const nonPending = reminders.filter((r) => r.status !== "pending");
    const nonPendingMatches = scoreReminderMatches(nonPending, filters);
    if (nonPendingMatches.length > 0) {
      const match = nonPendingMatches[0].reminder;
      const statusLabel =
        match.status === "sent"
          ? "sent"
          : match.status === "cancelled"
            ? "cancelled"
            : "processed";
      return {
        kind: "reply",
        reply: `“${match.body}” has already been ${statusLabel}, so it can’t be cancelled.`,
        clearPending: true,
      };
    }
  }

  if (pendingReminders.length === 0) {
    return {
      kind: "reply",
      reply: "You don’t have any pending reminders to remove.",
      clearPending: true,
    };
  }

  if (!displayTarget || !hasSearchCriteria) {
    return {
      kind: "reply",
      reply:
        "Which reminder would you like to remove? Try “cancel call Mom” or “remove my 4pm reminder”.",
      clearPending: true,
    };
  }

  return {
    kind: "reply",
    reply: `I couldn’t find a pending reminder matching “${displayTarget}”. Try “show my reminders” to see what’s scheduled.`,
    clearPending: true,
  };
}

// check for help commands or simple greetings
function isHelpOrGreeting(trimmed: string, withoutPolite: string): boolean {
  const candidates = [trimmed, withoutPolite].map((s) =>
    s.toLowerCase().replace(/[.!?]+$/, "").trim(),
  );
  if (trimmed.trim() === "?") return true;
  return candidates.some((s) =>
    /^(?:help(?:\s+me)?|what\s+can\s+(?:you|u)\s+do|how\s+does\s+this\s+work|commands|hi(?:\s+there)?|hello(?:\s+there)?|hey(?:\s+there|\s+delta)?)$/.test(
      s,
    ),
  );
}

// detect "show my reminders" questions and optional day filter
function parseListQuery(
  withoutPolite: string,
  now: Date,
): { matched: true; dayFilter: DayFilter | null } | { matched: false } {
  const s = withoutPolite
    .replace(/\s+(?:please|pls)$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();

  const isListPattern =
    /^(?:show|list|view|get|see|check)(?:\s+me)?(?:\s+all)?(?:\s+(?:my|the))?(?:\s+(?:upcoming|pending|scheduled))?(?:\s+(?:today'?s|tomorrow'?s|(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)(?:['’]s)?))?\s+reminders?(?:\s+(?:for|on)?\s*(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat))?$/i.test(
      s,
    ) ||
    /^(?:show|list)\s+(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)(?:['’]s)?(?:\s+reminders?)?$/i.test(
      s,
    ) ||
    /^(?:(?:my|upcoming|pending|scheduled)\s+)?reminders?(?:\s+(?:for|on)?\s*(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat))?$/i.test(
      s,
    ) ||
    /^upcoming(?:\s+reminders?)?$/i.test(s) ||
    /^what(?:'s|’s|\s+is|\s+are|\s+do\s+i\s+have)(?:\s+(?:my|the))?(?:\s+(?:upcoming|pending|scheduled))?(?:\s+reminders?)?(?:\s+(?:do\s+i\s+have|are\s+there|are\s+scheduled|scheduled|coming\s+up))?(?:\s+(?:for|on|this))?\s*(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)?$/i.test(
      s,
    ) &&
      /(?:reminders?|scheduled|do\s+i\s+have|today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)/i.test(
        s,
      ) ||
    /^(?:anything|do\s+i\s+have\s+anything)(?:\s+(?:scheduled|pending|upcoming))?(?:\s+(?:for|on|this))?\s+(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)$/i.test(
      s,
    ) ||
    /^do\s+i\s+have\s+anything(?:\s+(?:scheduled|pending|upcoming))?$/i.test(s);

  if (!isListPattern) return { matched: false };

  let dayFilter: DayFilter | null = null;
  if (/\btoday\b/i.test(s)) {
    dayFilter = { kind: "date", date: now, label: "today" };
  } else if (/\btomorrow\b/i.test(s)) {
    dayFilter = { kind: "date", date: addLocalDays(now, 1), label: "tomorrow" };
  } else {
    const wd =
      /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu|thur|thurs|fri|sat)(?:['’]s)?\b/i.exec(
        s,
      );
    if (wd) {
      const key = wd[1].toLowerCase();
      if (key in WEEKDAY_MAP) {
        const weekday = WEEKDAY_MAP[key];
        dayFilter = {
          kind: "weekday",
          weekday,
          label: WEEKDAY_NAMES[weekday],
        };
      }
    }
  }

  return { matched: true, dayFilter };
}

// filter upcoming pending reminders and format up to 8
function handleListQuery(
  dayFilter: DayFilter | null,
  reminders: ChatReminder[],
  now: Date,
): ChatAction {
  const nowMs = now.getTime();
  const upcoming = reminders
    .filter((r) => {
      if (r.status !== "pending" || r.remindAt <= nowMs) return false;
      if (dayFilter && !matchesDayFilter(r.remindAt, dayFilter)) return false;
      return true;
    })
    .sort((a, b) => a.remindAt - b.remindAt);

  if (upcoming.length === 0) {
    const emptyReply = dayFilter
      ? `You have no upcoming reminders for ${dayFilter.label}.`
      : "You have no upcoming reminders.";
    return { kind: "reply", reply: emptyReply, clearPending: true };
  }

  const shown = upcoming.slice(0, 8);
  const header = dayFilter
    ? `Upcoming reminders for ${dayFilter.label}:`
    : "Here are your upcoming reminders:";
  const lines = shown.map(
    (r) => `• ${r.body} — ${formatWhen(r.remindAt, now)}`,
  );
  if (upcoming.length > 8) {
    lines.push(`…and ${upcoming.length - 8} more`);
  }

  return {
    kind: "reply",
    reply: [header, ...lines].join("\n"),
    clearPending: true,
  };
}

// normalize chat prefixes and hand off to the reminder parser
function createFromReminderParser(text: string, now: Date): ChatAction {
  const normalizedInput = text
    .trim()
    .replace(/^(?:hey\s+)?delta[\s,:-]+/i, "")
    .replace(
      /^((?:(?:hey|hi|ok|okay|please|pls|can\s+you|could\s+you|would\s+you|will\s+you)[\s,]+)*)(?:add|create|schedule)\s+(?:a\s+|an\s+)?reminder\b/i,
      "$1set a reminder",
    );
  const parsed = parseReminder(normalizedInput, now);
  if (parsed.ok) {
    return { kind: "create", body: parsed.body, remindAt: parsed.remindAt };
  }
  return {
    kind: "reply",
    reply: parsed.error,
    tone: "error",
    clearPending: true,
  };
}

// main entry point: route chat text through each intent in priority order
export function parseChatInput(text: string, context: ChatContext): ChatAction {
  const now = context.now ?? new Date();
  const trimmed = text.trim();

  // Priority 1 — Pending Disambiguation Replies
  if (context.pendingChoice && context.pendingChoice.candidates.length > 0) {
    const pendingResult = handlePendingChoice(
      trimmed,
      context.pendingChoice,
      context.reminders,
    );
    if (pendingResult) return pendingResult;
  }

  const withoutPolite = stripPolitePrefix(trimmed);

  // Priority 2 — Protect Explicit Create Phrases from False Delete Matches
  if (EXPLICIT_CREATE_LEAD.test(withoutPolite)) {
    return createFromReminderParser(text, now);
  }

  // Priority 3 — Undo / Last Reminder Reference
  if (isUndoRequest(withoutPolite)) {
    if (context.lastReminderId != null) {
      const last = context.reminders.find((r) => r.id === context.lastReminderId);
      if (last) {
        if (last.status === "pending") {
          return { kind: "delete", reminder: last };
        }
        return {
          kind: "reply",
          reply: `“${last.body}” ${formatUndoNonPendingStatus(last.status)}, so it can’t be cancelled.`,
          clearPending: true,
        };
      }
    }
    return {
      kind: "reply",
      reply: "I don’t have a recent reminder to undo. Try “cancel <reminder name>”.",
      clearPending: true,
    };
  }

  // Priority 4 — Delete / Remove / Cancel / Mark Done Intent
  const deleteTarget = extractDeleteTarget(withoutPolite);
  if (deleteTarget !== null) {
    return handleDeleteIntent(deleteTarget, context.reminders, now);
  }

  // Priority 5 — Lightweight Read-Only list and help Commands
  if (isHelpOrGreeting(trimmed, withoutPolite)) {
    return {
      kind: "reply",
      reply: [
        "Here’s what I can help with:",
        "• Add: “Remind me tomorrow at 9am to call Mom”",
        "• Remove: “Cancel call Mom” or “Remove my 4pm reminder”",
        "• List: “Show my reminders” or “What’s tomorrow?”",
      ].join("\n"),
      clearPending: true,
    };
  }

  const listQuery = parseListQuery(withoutPolite, now);
  if (listQuery.matched) {
    return handleListQuery(listQuery.dayFilter, context.reminders, now);
  }

  // Priority 6 — Default to parseReminder(text, now) (Create)
  return createFromReminderParser(text, now);
}
