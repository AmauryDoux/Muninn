// Proactive advice, computed by rules from what the user told Muninn and what it observed.
// Pure: no I/O, no model. The model may later reword a tip, but the facts, numbers and the
// "because" list come from here, so every tip can be traced to the memory it was built on.
import { attrDate, attrMoney, attrNum, attrText, reviewMonthsFor, type Attrs, type Domain } from "./categories";
import { addDays, addMonths, ageOn, cmp, diffDays, nextAnniversary, parseCivil, parseDateFact, type CivilDate } from "./civil";
import { balances, formatMoney } from "./money";
import { normPlace, WEEKDAYS } from "./patterns";
import { describeWeather, weatherMatches, type WeatherSignals } from "./seasonal";
import { studyStats } from "./streaks";
import { tripSteps, type Trip } from "./trips";
import { daysUntil } from "./triggers";
import {
  anniversarySteps,
  birthdaySteps,
  holidayPlan,
  HOLIDAY_LEAD,
  inDays,
  isKid,
  isPartner,
  phaseOf,
  profileOf,
  stepLine,
  usedFacts,
  type HolidayPerson,
  type Phase,
  type Profile,
  type Step,
} from "./occasions";

export type { Step };

export interface TipPerson {
  id: string;
  name: string;
  relation: string;
}
export interface TipFact {
  id: string;
  subject_type: string;
  subject_id: string | null;
  key: string;
  value: string;
  created_at: string; // ISO
  review_after: string | null;
}
export interface TipItem {
  id: string;
  kind: string;
  subtype: string | null;
  title: string;
  status: string;
  person_id: string | null;
  requested_by_id: string | null;
  place_hint: string | null;
  attrs: Attrs | null;
  /** Local date the item is scheduled for (window start or due), or null. */
  date: string | null;
  overdue: boolean;
  created_at: string; // ISO
  updated_at: string; // ISO
}

export interface TipInput {
  today: CivilDate;
  localHour: number;
  people: TipPerson[];
  facts: TipFact[];
  /** Open items, plus items done in the last 90 days (for streaks and history). */
  items: TipItem[];
  snoozeCounts: Map<string, number>;
  patterns: Record<string, Record<string, unknown>>;
  weather: WeatherSignals | null;
  /** Temperatures in suggestions are written in °F (else °C). */
  fahrenheit?: boolean;
  /** Holidays and notable days in the next 4 weeks (respecting the user's holiday setting). */
  holidays?: { date: string; name: string }[];
  /** Birthdays and anniversaries found on linked calendars, matched to a known person (no event text). */
  calendarOccasions?: { date: string; person_id: string; key: "birthday" | "anniversary" }[];
  /** Trips in the next two weeks, from the user's items and travel-looking calendar events (no event text). */
  trips?: Trip[];
}

export interface Because {
  kind: "fact" | "item" | "pattern" | "weather";
  ref: string | null;
  text: string;
}

export interface Tip {
  rule: string;
  /** Dedupe key: a dismissed key never comes back; a new occurrence (next year's birthday) has a new key. */
  key: string;
  title: string;
  body: string;
  /** Concrete things to do, in order, each with when to do it. Built by code; the model may add ideas later. */
  steps: Step[];
  because: Because[];
  domain: Domain;
  /** 0..100 before feedback weighting. */
  score: number;
  item_id: string | null;
  /** Local date after which the tip is stale. */
  expires: string;
  /** Strings that any rewording must keep verbatim (names, amounts, dates). */
  keep: string[];
}

const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: CivilDate) => `${d.day} ${M[d.month - 1]}`;
const iso = (d: CivilDate) => `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
const told = (f: TipFact) => {
  const d = parseCivil(f.created_at.slice(0, 10));
  return d ? ` (you told me on ${day(d)} ${d.year})` : "";
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const KIDS = new Set(["daughter", "son", "child"]);

/** Urgency in 0..1 for something `d` days away (today = 1, a month out = small). */
function urgency(d: number): number {
  return d <= 0 ? 1 : 1 / (1 + d / 7);
}

type Rule = (x: TipInput, ctx: Ctx) => Tip[];
interface Ctx {
  person: Map<string, TipPerson>;
  fact: Map<string, TipFact>;
  open: TipItem[];
}

/** The people, facts and saved ideas a plan for this person draws on. */
function personPlanInput(x: TipInput, ctx: Ctx, p: TipPerson) {
  const facts = x.facts.filter((g) => g.subject_type === "person" && g.subject_id === p.id);
  const profile = profileOf(facts);
  const ideaItems = ctx.open.filter((i) => i.subtype === "gift_idea" && i.person_id === p.id);
  return { profile, ideaItems, ideas: ideaItems.slice(0, 3).map((i) => i.title) };
}

function planBecause(ctx: Ctx, name: string, profile: Profile, ideaItems: TipItem[]): Because[] {
  const out: Because[] = ideaItems.slice(0, 3).map((i) => ({ kind: "item" as const, ref: i.id, text: `you saved "${i.title}" as a gift idea for ${name}` }));
  for (const f of usedFacts(profile)) {
    const full = ctx.fact.get(f.id);
    out.push({ kind: "fact", ref: f.id, text: `${name}: ${f.key.replace(/_/g, " ")} = ${f.value}${full ? told(full) : ""}` });
  }
  return out;
}

const stepsBody = (steps: Step[]) =>
  steps
    .slice(0, 2)
    .map((s) => `${stepLine(s)}.`)
    .join(" ");

const PHASE_END: Record<Phase, number> = { plan: -8, prep: -3, eve: -1, day: 0 };

interface Occasion {
  key: "birthday" | "anniversary";
  ref: string;
  /** The fact it came from, or null when it came from a linked calendar. */
  fact: TipFact | null;
  person: TipPerson | null;
  date: CivilDate;
  born: number | null;
}

/** Birthdays and anniversaries in the next 3 weeks, from facts and from linked calendars (matched to a known person). */
function occasions(x: TipInput, person: Map<string, TipPerson>): Occasion[] {
  const out: Occasion[] = [];
  const has = new Set<string>();
  for (const f of x.facts) {
    if (f.key !== "birthday" && f.key !== "anniversary") continue;
    const df = parseDateFact(f.value);
    if (!df) continue;
    const next = nextAnniversary(df, x.today);
    if (daysUntil(next, x.today) > 21) continue;
    const p = f.subject_type === "person" && f.subject_id ? (person.get(f.subject_id) ?? null) : null;
    out.push({ key: f.key, ref: f.id, fact: f, person: p, date: next, born: df.year });
    has.add(`${p?.id ?? "me"}:${f.key}`);
  }
  for (const c of x.calendarOccasions ?? []) {
    const p = person.get(c.person_id);
    const d = parseCivil(c.date);
    if (!p || !d || has.has(`${p.id}:${c.key}`)) continue;
    const away = daysUntil(d, x.today);
    if (away < 0 || away > 21) continue;
    has.add(`${p.id}:${c.key}`);
    out.push({ key: c.key, ref: `cal-${p.id}`, fact: null, person: p, date: d, born: null });
  }
  return out;
}

const datePrep: Rule = (x, ctx) => {
  const { person } = ctx;
  const out: Tip[] = [];
  const everyone = [...person.values()];
  const kids = everyone.filter((p) => isKid(p.relation));
  const partner = everyone.find((p) => isPartner(p.relation)) ?? null;
  for (const o of occasions(x, person)) {
    const d = daysUntil(o.date, x.today);
    const phase = phaseOf(d);
    if (!phase) continue;
    // Whose day: the person; the user's own anniversary is celebrated with their partner; the user's own birthday is not planned.
    const isOwnAnniversary = o.key === "anniversary" && !o.person;
    if (o.key === "birthday" && !o.person) continue;
    if (o.person?.relation === "self") continue;
    const subject = o.person ?? partner;
    const name = subject?.name ?? "your partner";
    const plan = subject ? personPlanInput(x, ctx, subject) : { profile: profileOf([]), ideaItems: [] as TipItem[], ideas: [] as string[] };
    const age = o.key === "birthday" && o.born ? ageOn({ year: o.born, month: o.date.month, day: o.date.day }, o.date) : null;
    let steps: Step[];
    let what: string;
    if (o.key === "birthday") {
      what = `${name}'s birthday`;
      steps = birthdaySteps({
        name,
        relation: o.person!.relation,
        age,
        daysAway: d,
        date: o.date,
        today: x.today,
        profile: plan.profile,
        ideas: plan.ideas,
        kids: isKid(o.person!.relation) ? [] : kids.filter((k) => k.id !== o.person!.id).map((k) => k.name),
        partner: partner && partner.id !== o.person!.id ? partner.name : null,
      });
    } else if (isOwnAnniversary || (o.person && isPartner(o.person.relation))) {
      what = "your anniversary";
      const years = o.born ? o.date.year - o.born : null;
      steps = anniversarySteps({ partner: name, years, daysAway: d, date: o.date, today: x.today, profile: plan.profile, ideas: plan.ideas, hasKids: kids.length > 0 });
    } else {
      // Someone else's anniversary (parents, friends): a card in time and a call on the day.
      what = `${name}'s anniversary`;
      steps =
        phase === "day" ? [{ when: "Today", text: `Call or message ${name}` }] : phase === "prep" && d >= 4 ? [{ when: "Today", text: `Mail ${name} a card so it arrives on time` }] : [];
    }
    if (!steps.length) continue;
    const because: Because[] = [
      o.fact
        ? { kind: "fact", ref: o.fact.id, text: `${what} is ${day(o.date)}${told(o.fact)}` }
        : { kind: "item", ref: null, text: `${what} is on your calendar for ${day(o.date)}` },
      ...planBecause(ctx, name, plan.profile, plan.ideaItems),
    ];
    const title = `${what[0].toUpperCase()}${what.slice(1)} ${inDays(d)}${age ? ` (turns ${age})` : ""}`;
    out.push({
      rule: "date_prep",
      key: `date_prep:${o.ref}:${o.date.year}:${phase}`,
      title,
      body: stepsBody(steps),
      steps,
      because,
      domain: "none",
      score: 60 + 40 * urgency(d - 3),
      item_id: plan.ideaItems[0]?.id ?? null,
      expires: iso(addDays(o.date, PHASE_END[phase])),
      keep: [name, ...plan.ideas],
    });
  }
  return out;
};

const holidayPrep: Rule = (x, ctx) => {
  const out: Tip[] = [];
  const people: HolidayPerson[] = [...ctx.person.values()]
    .filter((p) => p.relation !== "self")
    .map((p) => {
      const { profile, ideas } = personPlanInput(x, ctx, p);
      return { ...p, profile, ideas };
    });
  for (const h of x.holidays ?? []) {
    const date = parseCivil(h.date);
    if (!date) continue;
    const d = daysUntil(date, x.today);
    const plan = holidayPlan(h.name, d, date, people);
    if (!plan?.steps.length) continue;
    const phase = phaseOf(d, HOLIDAY_LEAD[h.name])!;
    const because: Because[] = [{ kind: "item", ref: null, text: `${h.name} is ${day(date)}` }];
    for (const p of plan.for.slice(0, 4)) {
      const src = people.find((q) => q.id === p.id)!;
      const ideaItems = ctx.open.filter((i) => i.subtype === "gift_idea" && i.person_id === p.id);
      because.push(...planBecause(ctx, src.name, src.profile, ideaItems).slice(0, 2));
    }
    out.push({
      rule: "holiday_prep",
      key: `holiday_prep:${h.name}:${date.year}:${phase}`,
      title: `${h.name} ${inDays(d)}`,
      body: stepsBody(plan.steps),
      steps: plan.steps,
      because,
      domain: "none",
      score: 50 + 40 * urgency(d - 3),
      item_id: null,
      expires: iso(addDays(date, phase === "plan" ? -Math.min(8, d) : PHASE_END[phase])),
      keep: plan.for.slice(0, 3).map((p) => p.name),
    });
  }
  return out;
};

/** The day before an appointment or an event you noted: what to get ready tonight. */
const eventPrep: Rule = (x, { open, person }) =>
  open
    .filter((i) => (i.subtype === "appointment" || i.subtype === "occasion") && i.date)
    .flatMap((i) => {
      const d = daysUntil(parseCivil(i.date!)!, x.today);
      if (d !== 1) return [];
      const who = i.person_id ? person.get(i.person_id) : null;
      const health = i.subtype === "appointment";
      const steps: Step[] = health
        ? [
            { when: "Tonight", text: `Write down your questions and anything that changed since last time${who && who.relation !== "self" ? ` for ${who.name}` : ""}` },
            { when: "Tomorrow", text: "Bring your insurance card and a list of medication you take" },
          ]
        : [
            { when: "Tonight", text: `Get ready for ${i.title}: what to bring${who ? `, a gift or card for ${who.name}` : ""}, and how you're getting there` },
          ];
      return [
        {
          rule: "event_prep",
          key: `event_prep:${i.id}:${i.date}`,
          title: `Tomorrow: ${i.title}`,
          body: stepsBody(steps),
          steps,
          because: [{ kind: "item" as const, ref: i.id, text: `you noted "${i.title}" for ${day(parseCivil(i.date!)!)}` }],
          domain: (health ? "health" : "none") as Domain,
          score: 65,
          item_id: i.id,
          expires: i.date!,
          keep: [i.title],
        },
      ];
    });

const snoozeHabit: Rule = (x, { open }) => {
  const out: Tip[] = [];
  const dh = x.patterns.done_hour as { hour?: number } | undefined;
  for (const it of open) {
    const n = x.snoozeCounts.get(it.id) ?? 0;
    if (n < 3) continue;
    const better = typeof dh?.hour === "number" ? ` You usually get things done around ${String(dh.hour).padStart(2, "0")}:00; want to move it there?` : " Pick a time that works, break it into a smaller first step, or drop it.";
    const because: Because[] = [{ kind: "item", ref: it.id, text: `you snoozed "${it.title}" ${n} times` }];
    if (typeof dh?.hour === "number") because.push({ kind: "pattern", ref: "done_hour", text: `most of your completions happen around ${dh.hour}:00` });
    out.push({
      rule: "snooze_habit",
      key: `snooze_habit:${it.id}:${Math.floor(n / 3)}`,
      title: `You've snoozed "${it.title}" ${n} times`,
      body: better.trim(),
      steps: [
        { when: typeof dh?.hour === "number" ? `Today around ${String(dh.hour).padStart(2, "0")}:00` : "Today", text: `Spend 5 minutes on the smallest first step of "${it.title}"` },
        { when: "Or", text: "Drop it if it no longer matters" },
      ],
      because,
      domain: "none",
      score: 40 + Math.min(30, n * 5),
      item_id: it.id,
      expires: iso(addMonths(x.today, 1)),
      keep: [it.title],
    });
  }
  return out;
};

const staleFacts: Rule = (x, { person }) => {
  const byPerson = new Map<string, TipFact[]>();
  for (const f of x.facts) {
    if (f.subject_type !== "person" || !f.subject_id) continue;
    const p = person.get(f.subject_id);
    if (!p || !KIDS.has(p.relation)) continue;
    const months = reviewMonthsFor(f.key, p.relation);
    if (!months) continue;
    const created = parseCivil(f.created_at.slice(0, 10));
    const due = f.review_after ? parseCivil(f.review_after.slice(0, 10)) : created ? addMonths(created, months) : null;
    if (!due || cmp(due, x.today) > 0) continue;
    byPerson.set(p.id, [...(byPerson.get(p.id) ?? []), f]);
  }
  const out: Tip[] = [];
  for (const [pid, fs] of byPerson) {
    const p = person.get(pid)!;
    const keys = fs.map((f) => `${f.key.replace(/_/g, " ")} (${f.value})`);
    out.push({
      rule: "stale_fact",
      key: `stale_fact:${pid}:${fs.map((f) => f.id).sort().join(",")}`,
      title: `Check ${p.name}'s details`,
      body: `Kids change fast. These are getting old: ${list(keys.slice(0, 4))}. Still right?`,
      steps: [{ when: "Next time you're together", text: `Check ${p.name}'s ${list(fs.slice(0, 3).map((f) => f.key.replace(/_/g, " ")))} and tell me what changed` }],
      because: fs.slice(0, 4).map((f) => ({ kind: "fact" as const, ref: f.id, text: `${p.name}: ${f.key.replace(/_/g, " ")} = ${f.value}${told(f)}` })),
      domain: "none",
      score: 35,
      item_id: null,
      expires: iso(addMonths(x.today, 2)),
      keep: [p.name],
    });
  }
  return out;
};

const warrantyEnding: Rule = (x, { open }) =>
  open
    .filter((i) => i.subtype === "warranty")
    .flatMap((i) => {
      const end = attrDate(i.attrs, "expires_on");
      if (!end) return [];
      const d = daysUntil(end, x.today);
      if (d < 0 || d > 45) return [];
      const store = attrText(i.attrs, "store");
      return [
        {
          rule: "warranty_ending",
          key: `warranty_ending:${i.id}`,
          title: `${i.title}: warranty ends ${d === 0 ? "today" : `in ${d} days`}`,
          body: `If anything is wrong with it, claim before ${day(end)}${store ? ` (bought at ${store})` : ""}. Afterwards repairs are on you.`,
          steps: [
            { when: "This week", text: `Test ${i.title} properly: every function, any noise, scratch or fault` },
            { when: `Before ${day(end)}`, text: `If anything is off, find the receipt and claim${store ? ` with ${store}` : ""}` },
          ],
          because: [{ kind: "item" as const, ref: i.id, text: `you logged the warranty for "${i.title}" ending ${day(end)} ${end.year}` }],
          domain: "finance" as Domain,
          score: 50 + 40 * urgency(d),
          item_id: i.id,
          expires: iso(end),
          keep: [i.title],
        },
      ];
    });

const debtAging: Rule = (x, { open, person }) => {
  const debts = open
    .filter((i) => i.subtype === "debt")
    .map((i) => ({ i, amount: attrMoney(i.attrs, "amount"), since: attrDate(i.attrs, "since") ?? parseCivil(i.created_at.slice(0, 10)) }))
    .filter((d): d is { i: TipItem; amount: NonNullable<ReturnType<typeof attrMoney>>; since: CivilDate } => !!d.amount && !!d.since);
  const out: Tip[] = [];
  for (const b of balances(debts.map((d) => ({ person_id: d.i.person_id, direction: d.i.attrs?.direction === "i_owe_them" ? "i_owe_them" : "they_owe_me", amount: d.amount, open: true })))) {
    const mine = debts.filter((d) => d.i.person_id === b.person_id && d.amount.cur === b.cur);
    const oldest = mine.reduce((a, d) => (cmp(d.since, a) < 0 ? d.since : a), mine[0].since);
    const age = diffDays(oldest, x.today);
    const theyOwe = b.minor > 0;
    if (age < (theyOwe ? 30 : 14)) continue;
    const who = (b.person_id && person.get(b.person_id)?.name) || "Someone";
    const amt = formatMoney({ minor: Math.abs(b.minor), cur: b.cur });
    const weeks = Math.floor(age / 7);
    out.push({
      rule: "debt_aging",
      key: `debt_aging:${b.person_id ?? "none"}:${b.cur}:${Math.abs(b.minor)}:${Math.floor(weeks / 4)}`,
      title: theyOwe ? `${who} owes you ${amt}` : `You owe ${who} ${amt}`,
      body: theyOwe
        ? `It's been ${plural(weeks, "week")}. A light "no rush, but…" message usually does it.`
        : `It's been ${plural(weeks, "week")}. Settling small debts quickly keeps things easy.`,
      steps: theyOwe
        ? [{ when: "Today", text: `Send ${who} a light message: "Hey, no rush, but could you send me the ${amt} when you get a chance?"` }]
        : [{ when: "Today", text: `Pay ${who} back the ${amt}, then mark it settled here` }],
      because: mine.slice(0, 4).map((d) => ({ kind: "item" as const, ref: d.i.id, text: `"${d.i.title}" on ${day(d.since)}` })),
      domain: "finance",
      score: 30 + Math.min(40, weeks * 3),
      item_id: mine[0].i.id,
      expires: iso(addMonths(x.today, 1)),
      keep: [who, amt],
    });
  }
  return out;
};

const errandGroup: Rule = (x, { open }) => {
  const groups = new Map<string, TipItem[]>();
  for (const i of open) {
    if (i.kind !== "task") continue;
    const p = normPlace(i.place_hint);
    if (p) groups.set(p, [...(groups.get(p) ?? []), i]);
  }
  const ed = x.patterns.errand_day as { name?: string } | undefined;
  const out: Tip[] = [];
  for (const [place, items] of groups) {
    if (items.length < 2) continue;
    // "Target" as the user wrote it is a store's name: "at Target". "pharmacy" is a kind of place: "at the pharmacy".
    const named = (p: string) => p.length > 0 && p.split(/\s+/).every((w) => w.length <= 2 || /^[A-Z0-9]/.test(w));
    const written = items.map((i) => (i.place_hint ?? "").trim()).find(named) ?? null;
    const where = written ?? `the ${place}`;
    const because: Because[] = items.slice(0, 5).map((i) => ({ kind: "item" as const, ref: i.id, text: `"${i.title}" is at ${where}` }));
    if (ed?.name) because.push({ kind: "pattern", ref: "errand_day", text: `you usually run errands on ${ed.name}` });
    out.push({
      rule: "errand_group",
      key: `errand_group:${place}:${items.map((i) => i.id).sort().join(",")}`,
      title: `${items.length} errands at ${where}`,
      body: `${list(items.slice(0, 4).map((i) => i.title))}. One trip covers them${ed?.name ? `, maybe ${ed.name} as usual` : ""}.`,
      steps: [{ when: ed?.name ? `${ed.name}` : "Next time you go out", text: `One trip to ${where} for all ${items.length}` }],
      because,
      domain: "none",
      score: 30 + items.length * 8,
      item_id: items[0].id,
      expires: iso(addMonths(x.today, 1)),
      keep: items.slice(0, 4).map((i) => i.title),
    });
  }
  return out;
};

const errandBatching: Rule = (x) => {
  const t = x.patterns.errand_trips as { per_week?: number; days_per_week?: number } | undefined;
  const ed = x.patterns.errand_day as { name?: string } | undefined;
  if (!t?.per_week || !t.days_per_week || t.per_week < 3 || t.days_per_week < 2.5) return [];
  const save = Math.max(1, Math.round(t.days_per_week - 1));
  const dayName = ed?.name ?? WEEKDAYS[6];
  return [
    {
      rule: "errand_batching",
      key: `errand_batching:${x.today.year}-${x.today.month}`,
      title: `About ${t.per_week} store runs a week`,
      body: `They're spread over ${t.days_per_week} days a week. Grouping them on ${dayName} could save about ${plural(save, "trip")} a week.`,
      steps: [{ when: `This ${dayName}`, text: "Collect the week's errands and do them in one go" }],
      because: [{ kind: "pattern", ref: "errand_trips", text: `in the last 4 weeks you completed errands on about ${t.days_per_week} different days a week` }],
      domain: "none",
      score: 30,
      item_id: null,
      expires: iso(addMonths(x.today, 1)),
      keep: [dayName],
    },
  ];
};

const overduePile: Rule = (x, { open }) => {
  const od = open.filter((i) => i.overdue && i.kind === "task");
  if (od.length < 5) return [];
  return [
    {
      rule: "overdue_pile",
      key: `overdue_pile:${iso(x.today)}`,
      title: `${od.length} things are overdue`,
      body: "Five minutes of triage helps: do one now, give each of the rest a new day, and drop what no longer matters.",
      steps: [
        { when: "Now", text: `Do the one that matters most${od[0] ? `, maybe "${od[0].title}"` : ""}` },
        { when: "Then", text: "Give each of the rest a new day, and drop what no longer matters" },
      ],
      because: od.slice(0, 3).map((i) => ({ kind: "item" as const, ref: i.id, text: `"${i.title}" is overdue` })),
      domain: "none",
      score: 45 + Math.min(30, od.length * 2),
      item_id: null,
      expires: iso(x.today),
      keep: [],
    },
  ];
};

const followUpDue: Rule = (x, { open, person }) =>
  open
    .filter((i) => i.subtype === "follow_up" && i.date)
    .flatMap((i) => {
      const d = daysUntil(parseCivil(i.date!)!, x.today);
      if (d < 0 || d > 2) return [];
      const by = (i.requested_by_id && person.get(i.requested_by_id)) || (i.person_id && person.get(i.person_id)) || null;
      return [
        {
          rule: "follow_up_due",
          key: `follow_up_due:${i.id}:${i.date}`,
          title: `${by ? `${by.name} expects ` : ""}"${i.title}" ${d === 0 ? "today" : d === 1 ? "tomorrow" : "in 2 days"}`,
          body: "Block 30 minutes for it now, or send a short heads-up if it will slip.",
          steps: [
            { when: d === 0 ? "This morning" : "Today", text: `Block 30 minutes for "${i.title}"` },
            { when: "If it will slip", text: `Send ${by ? by.name : "them"} a short heads-up with a new date` },
          ],
          because: [{ kind: "item" as const, ref: i.id, text: `you noted "${i.title}"${by ? ` for ${by.name}` : ""}, due ${day(parseCivil(i.date!)!)}` }],
          domain: "none" as Domain,
          score: 55 + 30 * urgency(d) + (by && (by.relation === "boss" || by.relation === "colleague") ? 10 : 0),
          item_id: i.id,
          expires: i.date!,
          keep: [i.title, ...(by ? [by.name] : [])],
        },
      ];
    });

const study: Rule = (x) => {
  const sessions = x.items
    .filter((i) => i.subtype === "study_session")
    .map((i) => ({ date: i.date ?? i.created_at.slice(0, 10), minutes: attrNum(i.attrs, "minutes") ?? 30 }));
  const certs = x.items.filter((i) => i.subtype === "cert" && i.status === "open");
  if (!sessions.length && !certs.length) return [];
  const s = studyStats(sessions, x.today);
  const out: Tip[] = [];
  if (s.current >= 2 && !s.todayDone && x.localHour >= 17) {
    out.push({
      rule: "study_streak",
      key: `study_streak:${iso(x.today)}`,
      title: `Keep your ${s.current}-day study streak`,
      body: "Even one 20-minute lab today keeps it going.",
      steps: [{ when: "Tonight", text: "One 20-minute lab or chapter" }],
      because: [{ kind: "pattern", ref: null, text: `you logged study sessions ${s.current} days in a row` }],
      domain: "none",
      score: 50,
      item_id: null,
      expires: iso(x.today),
      keep: [],
    });
  } else if (s.daysSinceLast != null && s.daysSinceLast >= 7) {
    out.push({
      rule: "study_gap",
      key: `study_gap:${s.last}`,
      title: `${s.daysSinceLast} days since your last study session`,
      body: certs.length ? `Short, regular sessions beat cramming for ${certs[0].title}. Book one tonight?` : "Short, regular sessions beat cramming. Book one tonight?",
      steps: [{ when: "Tonight", text: "30 minutes, one topic, then log it here" }],
      because: [{ kind: "pattern", ref: null, text: `your last logged session was on ${day(parseCivil(s.last!)!)}` }],
      domain: "none",
      score: 35 + Math.min(25, s.daysSinceLast),
      item_id: null,
      expires: iso(addMonths(x.today, 1)),
      keep: certs.length ? [certs[0].title] : [],
    });
  }
  for (const c of certs) {
    const need = attrNum(c.attrs, "cpe_required");
    const done = attrNum(c.attrs, "cpe_done") ?? 0;
    const end = attrDate(c.attrs, "expires_on");
    if (!need || !end || done >= need) continue;
    const d = daysUntil(end, x.today);
    if (d < 0 || d > 365) continue;
    const left = need - done;
    const months = Math.max(1, Math.ceil(d / 30));
    out.push({
      rule: "cert_cpe",
      key: `cert_cpe:${c.id}:${done}`,
      title: `${c.title}: ${left} CPE to go`,
      body: `That's about ${Math.ceil(left / months)} a month until ${day(end)} ${end.year}.`,
      steps: [{ when: "This month", text: `Get ${Math.ceil(left / months)} CPE: a webinar, a conference talk or a course module` }],
      because: [{ kind: "item", ref: c.id, text: `you logged ${done} of ${need} CPE for ${c.title}, expiring ${day(end)} ${end.year}` }],
      domain: "none",
      score: 35 + 40 * urgency(d / 4),
      item_id: c.id,
      expires: iso(addMonths(x.today, 1)),
      keep: [c.title, String(left)],
    });
  }
  return out;
};

const weather: Rule = (x, { open }) => {
  if (!x.weather) return [];
  const w = x.weather;
  return open
    .filter((i) => i.subtype === "seasonal")
    .flatMap((i) => {
      const cue = attrText(i.attrs, "weather");
      if (!cue || !weatherMatches(cue, w)) return [];
      // Only when it is due within 45 days or already overdue, so "winter tires" doesn't fire in a cold June.
      if (i.date && daysUntil(parseCivil(i.date)!, x.today) > 45) return [];
      const why = describeWeather(cue, w, x.fahrenheit ?? false);
      return [
        {
          rule: "weather",
          key: `weather:${i.id}:${x.today.year}-${x.today.month}`,
          title: `Good week for: ${i.title}`,
          body: `The forecast says ${why}.`,
          steps: [{ when: "This week", text: i.title }],
          because: [
            { kind: "weather" as const, ref: null, text: `forecast for your home: ${why}` },
            { kind: "item" as const, ref: i.id, text: `"${i.title}" is on your seasonal checklist` },
          ],
          domain: "none" as Domain,
          score: 60,
          item_id: i.id,
          expires: iso(addDays(x.today, 14)),
          keep: [i.title],
        },
      ];
    });
};


const tripPrep: Rule = (x) => {
  const out: Tip[] = [];
  for (const t of x.trips ?? []) {
    const start = parseCivil(t.date);
    if (!start) continue;
    const d = diffDays(x.today, start);
    if (d < 0 || d > 7) continue;
    const steps = tripSteps(t, x.today, !!x.weather?.cold);
    const name = t.title ?? "Your trip";
    out.push({
      rule: "trip_prep",
      key: `trip_prep:${t.date}:${t.item_id ?? "calendar"}`,
      title: d === 0 ? `${name} is today` : d === 1 ? `${name} is tomorrow` : `${name} on ${day(start)}`,
      body: `${steps.map(stepLine).join(". ")}.`,
      steps,
      because: [t.item_id ? { kind: "item" as const, ref: t.item_id, text: `you noted "${t.title}"` } : { kind: "item" as const, ref: null, text: `your calendar has a trip starting ${day(start)}` }],
      domain: "none",
      score: 40 + Math.round(urgency(d) * 50),
      item_id: t.item_id,
      expires: t.date,
      keep: t.title ? [t.title] : [],
    });
  }
  return out;
};

export const RULES: Record<string, Rule> = {
  date_prep: datePrep,
  holiday_prep: holidayPrep,
  event_prep: eventPrep,
  trip_prep: tripPrep,
  snooze_habit: snoozeHabit,
  stale_fact: staleFacts,
  warranty_ending: warrantyEnding,
  debt_aging: debtAging,
  errand_group: errandGroup,
  errand_batching: errandBatching,
  overdue_pile: overduePile,
  follow_up_due: followUpDue,
  study: study,
  weather: weather,
};

export function generateTips(x: TipInput): Tip[] {
  const ctx: Ctx = { person: new Map(x.people.map((p) => [p.id, p])), fact: new Map(x.facts.map((f) => [f.id, f])), open: x.items.filter((i) => i.status === "open") };
  const out: Tip[] = [];
  for (const rule of Object.values(RULES)) out.push(...rule(x, ctx));
  return out;
}

export interface RuleFeedback {
  acted: number;
  dismissed: number;
}

/**
 * Feedback weight per rule: the mean of a Beta(acted + 2, dismissed + 1) prior, i.e. starts at 2/3 and
 * moves with the user's taps. A rule dismissed 3+ times without a single act in the window is muted (0).
 * The planner's suggestions ("assistant") are never muted as a whole: each one is about something different, and
 * the planner already sees what was dismissed and avoids it, so three unrelated "Not useful" taps must not silence
 * every personal suggestion for 90 days.
 */
export function ruleWeight(fb: RuleFeedback | undefined, rule?: string): number {
  const a = fb?.acted ?? 0;
  const d = fb?.dismissed ?? 0;
  if (d >= 3 && a === 0 && rule !== "assistant") return 0;
  return (a + 2) / (a + d + 3);
}

/**
 * Pick what to show: drop dismissed and snoozed keys, weight by feedback, keep at most one tip per rule
 * (two for dates, since two birthdays can be close), and return the best `max`.
 */
export function selectTips(tips: Tip[], opts: { hidden: Set<string>; feedback: Record<string, RuleFeedback>; max?: number }): (Tip & { weighted: number })[] {
  const max = opts.max ?? 3;
  const perRule = new Map<string, number>();
  const ranked = tips
    .filter((t) => !opts.hidden.has(t.key))
    .map((t) => ({ ...t, weighted: Math.round(t.score * ruleWeight(opts.feedback[t.rule], t.rule) * 100) / 100 }))
    .filter((t) => t.weighted > 0)
    .sort((a, b) => b.weighted - a.weighted || a.key.localeCompare(b.key));
  const out: (Tip & { weighted: number })[] = [];
  for (const t of ranked) {
    const n = perRule.get(t.rule) ?? 0;
    if (n >= (t.rule === "date_prep" || t.rule === "assistant" ? 2 : 1)) continue;
    perRule.set(t.rule, n + 1);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Guard for model rewording: the new text must keep every number and every `keep` string of the draft,
 * add no links, and stay short. Otherwise the code-written draft is used.
 */
export function rewordIsFaithful(draft: string, keep: string[], text: string): boolean {
  if (!text || text.length > 320 || /https?:|www\./i.test(text)) return false;
  const number = /\d+(?:[.,]\d+)?/g;
  const nums: string[] = draft.match(number) ?? [];
  for (const n of nums) if (!text.includes(n)) return false;
  // Both ways: a number the draft doesn't have (a count of days from an older draft, a guessed price) is wrong.
  for (const n of text.match(number) ?? []) if (!nums.includes(n)) return false;
  const lower = text.toLowerCase();
  for (const k of keep) if (k && !lower.includes(k.toLowerCase())) return false;
  return true;
}
