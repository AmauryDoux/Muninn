// Day plans: "Your day" on Today, and a full plan for any of the next two weeks ("plan my Saturday").
// The server builds the plan with code (worker/core/dayplan.ts); this only shows it.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { errText } from "./auth";
import { Icon } from "./icons";
import { Back, SectionH } from "./ui";

type Block =
  | { kind: "event"; start: number; end: number; title: string; ref: string; location: string | null }
  | { kind: "item"; start: number; end: number; title: string; ref: string; done: boolean }
  | { kind: "task"; start: number; end: number; title: string; ref: string; why: "overdue" | "due" | "anytime"; for: string | null }
  | { kind: "errands"; start: number; end: number; place: string; title: string; stops: { id: string; title: string }[] }
  | { kind: "review"; start: number; end: number; title: string };

export interface DayPlan {
  date: string;
  start: number;
  end: number;
  blocks: Block[];
  allDay: { id: string; title: string }[];
  moments: { kind: "holiday" | "date"; title: string; ref: string | null }[];
  suggestions: { id: string; title: string; steps: { when: string; text: string }[] }[];
  weather: { tmin: number; tmax: number; rain: number | null } | null;
  later: { id: string; title: string; why: "overdue" | "due" | "anytime" | "errand" }[];
  free: number;
  longestFree: { start: number; end: number } | null;
}

/** Days a plan can be made for, counting today. */
export const PLAN_DAYS = 15;

const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const plusDays = (s: string, n: number) => new Date(toDate(s).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** "9:30 AM" (or "09:30" where the locale says so) for minutes after local midnight. */
export function clock(m: number): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(new Date(Date.UTC(2000, 0, 1, 0, Math.min(m, 24 * 60 - 1))));
}

function dayLabel(d: string, today: string): string {
  if (d === today) return "Today";
  if (d === plusDays(today, 1)) return "Tomorrow";
  return new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "short", day: "numeric" }).format(toDate(d));
}

function longDay(d: string): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(toDate(d));
}

/** Fahrenheit where the locale's region is the US (or a few others that use it), else Celsius. */
function useFahrenheit(): boolean {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    return ["US", "LR", "MM", "BS", "BZ", "KY", "PW"].includes(region ?? "");
  } catch {
    return false;
  }
}

/** "48 to 61°F, rain 70%" from a forecast in Celsius. */
export function weatherLine(w: { tmin: number; tmax: number; rain: number | null }): string {
  const f = useFahrenheit();
  const t = (c: number) => Math.round(f ? (c * 9) / 5 + 32 : c);
  const rain = w.rain != null && w.rain >= 30 ? `, rain ${w.rain}%` : "";
  return `${t(w.tmin)} to ${t(w.tmax)}°${f ? "F" : "C"}${rain}`;
}

const hours = (m: number) => (m >= 90 ? `${Math.round(m / 30) / 2} hours` : `${m} min`);

const WHY: Record<string, string> = { overdue: "Overdue", due: "Due today", anytime: "When you can", errand: "Errand" };

function BlockRow({ b, past }: { b: Block; past?: boolean }) {
  const time = (
    <span className="plan-time">
      {clock(b.start)}
      <span className="muted">{clock(b.end)}</span>
    </span>
  );
  if (b.kind === "errands") {
    return (
      <div className={past ? "plan-row past" : "plan-row"}>
        {time}
        <span className="grow">
          <span className="plan-title">
            <Icon name="location" size={16} /> Errand run: {b.place}
          </span>
          {b.stops.map((s) => (
            <a key={s.id} className="plan-stop" href={`#/item/${s.id}`}>
              {s.title}
            </a>
          ))}
        </span>
      </div>
    );
  }
  if (b.kind === "review") {
    return (
      <a className={past ? "plan-row past" : "plan-row"} href="#/review">
        {time}
        <span className="grow">
          <span className="plan-title">
            <Icon name="repeat" size={16} /> Weekly review
          </span>
          <span className="cal-sub">Look back at the week and set up the next one</span>
        </span>
      </a>
    );
  }
  const href = b.kind === "event" ? undefined : `#/item/${b.ref}`;
  const sub = b.kind === "event" ? b.location : b.kind === "task" ? [WHY[b.why], b.for && `for ${b.for}`].filter(Boolean).join(" · ") : null;
  const body = (
    <>
      {time}
      <span className="grow">
        <span className={b.kind === "item" && b.done ? "plan-title done" : "plan-title"}>
          <Icon name={b.kind === "event" ? "calendar" : b.kind === "task" && b.why === "overdue" ? "clock" : "check"} size={16} /> {b.title}
        </span>
        {sub && <span className={b.kind === "task" && b.why === "overdue" ? "cal-sub tone-bad" : "cal-sub"}>{sub}</span>}
      </span>
    </>
  );
  return href ? (
    <a className={`plan-row k-${b.kind}${past ? " past" : ""}`} href={href}>
      {body}
    </a>
  ) : (
    <div className={`plan-row k-${b.kind}${past ? " past" : ""}`}>{body}</div>
  );
}

/** The timeline with free stretches of an hour or more shown between blocks. */
function Timeline({ plan, from, dimBefore }: { plan: DayPlan; from?: number; dimBefore?: number }) {
  const rows: ReactNode[] = [];
  let cursor = Math.max(plan.start, from ?? 0);
  const blocks = plan.blocks.filter((b) => from == null || b.end > from);
  blocks.forEach((b, i) => {
    if (b.start - cursor >= 60 && cursor < plan.end) {
      rows.push(
        <div key={`f${i}`} className="plan-row free">
          <span className="plan-time">{clock(cursor)}</span>
          <span className="grow muted">Free for {hours(Math.min(b.start, plan.end) - cursor)}</span>
        </div>,
      );
    }
    rows.push(<BlockRow key={i} b={b} past={dimBefore != null && b.end <= dimBefore} />);
    cursor = Math.max(cursor, b.end);
  });
  if (plan.end - cursor >= 60) {
    rows.push(
      <div key="fend" className="plan-row free">
        <span className="plan-time">{clock(cursor)}</span>
        <span className="grow muted">Free for the rest of the day</span>
      </div>,
    );
  }
  return <>{rows}</>;
}

function usePlan(date: string) {
  const [data, setData] = useState<{ plan: DayPlan; today: string } | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    setErr("");
    api<{ plan: DayPlan; today: string }>(`/api/plan?date=${encodeURIComponent(date)}`)
      .then(setData)
      .catch((e) => setErr(errText(e)));
  }, [date]);
  useEffect(load, [load]);
  return { data, err, reload: load };
}

const nowMinutes = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};

/** "Your day" on Today: what is left of today's plan, in order. */
export function PlanCard({ refresh }: { refresh: number }) {
  const { data, reload } = usePlan("today");
  useEffect(() => {
    if (refresh) reload();
  }, [refresh, reload]);
  if (!data) return null;
  const p = data.plan;
  const now = nowMinutes();
  const ahead = p.blocks.filter((b) => b.end > now);
  if (!ahead.length && !p.later.length) return null;
  const shown = ahead.slice(0, 5);
  return (
    <section className="card plan">
      <div className="kicker">
        <Icon name="clock" size={14} /> Your day
        {p.weather && <span className="plan-kw">{weatherLine(p.weather)}</span>}
      </div>
      {shown.length ? (
        <div className="plan-list">
          <Timeline plan={{ ...p, blocks: shown, end: shown[shown.length - 1].end }} from={now} />
        </div>
      ) : (
        <p className="small muted">Nothing else planned for today.</p>
      )}
      <div className="row">
        <a className="btn small" href={`#/plan/${data.today}`}>
          {ahead.length > shown.length ? `Full plan, ${ahead.length - shown.length} more` : "Full plan"}
        </a>
        <a className="btn small ghost" href={`#/plan/${plusDays(data.today, 1)}`}>
          Tomorrow
        </a>
        <span className="grow" />
        {p.later.length > 0 && <span className="small tone-warn">{p.later.length} didn't fit</span>}
      </div>
    </section>
  );
}

/** The full plan for one day, with a strip to switch between the next two weeks. */
export function PlanScreen({ date, onBack }: { date: string; onBack: () => void }) {
  const { data, err } = usePlan(date);
  const today = data?.today ?? null;
  const day = data?.plan.date ?? date;
  return (
    <div>
      <Back onClick={onBack} />
      <h1 className="largetitle">{data ? (day === data.today ? "Today's plan" : longDay(day)) : "Plan"}</h1>
      {today && (
        <div className="chips plan-days" role="tablist" aria-label="Day">
          {Array.from({ length: 8 }, (_, i) => plusDays(today, i)).map((d) => (
            <a key={d} role="tab" aria-selected={d === day} className={d === day ? "chip on" : "chip"} href={`#/plan/${d}`}>
              {dayLabel(d, today)}
            </a>
          ))}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      {!data && !err && <p className="muted center">Loading…</p>}
      {data && <PlanBody plan={data.plan} isToday={day === data.today} />}
    </div>
  );
}

function PlanBody({ plan, isToday }: { plan: DayPlan; isToday: boolean }) {
  const p = plan;
  const wet = p.weather?.rain != null && p.weather.rain >= 60 && p.blocks.some((b) => b.kind === "errands");
  return (
    <>
      {p.weather && (
        <p className="plan-weather">
          <Icon name="cloud" size={16} /> {weatherLine(p.weather)}
          {wet && <span className="plan-wet">Rain likely: take an umbrella on the errand run.</span>}
        </p>
      )}
      {(p.moments.length > 0 || p.allDay.length > 0) && (
        <section className="card tight">
          {p.moments.map((m, i) => (
            <div key={`m${i}`} className="cal-row">
              <span className={`cal-ic k-${m.kind}`}>
                <Icon name={m.kind === "date" ? "calendarHeart" : "flag"} size={18} />
              </span>
              <span className="grow">
                <span className="cal-title">{m.title}</span>
              </span>
            </div>
          ))}
          {p.allDay.map((a) => (
            <div key={a.id} className="cal-row">
              <span className="cal-ic k-event">
                <Icon name="calendar" size={18} />
              </span>
              <span className="grow">
                <span className="cal-title">{a.title}</span>
              </span>
              <span className="cal-time">All day</span>
            </div>
          ))}
        </section>
      )}
      {p.blocks.length ? (
        <section className="card tight plan-list">
          <Timeline plan={p} dimBefore={isToday ? nowMinutes() : undefined} />
        </section>
      ) : (
        <section className="card">
          <p className="small muted">Nothing planned. {p.free >= 60 ? `You have ${hours(p.free)} free.` : ""}</p>
        </section>
      )}
      {p.later.length > 0 && (
        <>
          <SectionH count={p.later.length}>Didn't fit</SectionH>
          <section className="card tight">
            {p.later.map((l) => (
              <a key={l.id} className="cal-row" href={`#/item/${l.id}`}>
                <span className="cal-ic k-item">
                  <Icon name={l.why === "errand" ? "location" : "check"} size={18} />
                </span>
                <span className="grow">
                  <span className="cal-title">{l.title}</span>
                  <span className="cal-sub">{WHY[l.why]}</span>
                </span>
              </a>
            ))}
          </section>
        </>
      )}
      {isToday && p.suggestions.length > 0 && (
        <>
          <SectionH>For you today</SectionH>
          <section className="card">
            {p.suggestions.map((s) => (
              <div key={s.id} className="plan-sugg">
                <p className="t">{s.title}</p>
                {s.steps.length > 0 && (
                  <ol className="steps">
                    {s.steps.map((x, i) => (
                      <li key={i}>
                        <span className="when">{x.when}</span>
                        <span>{x.text}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </section>
        </>
      )}
      <p className="small muted center">Ask "plan my Saturday" in the chat to talk it through.</p>
    </>
  );
}
