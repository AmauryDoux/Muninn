import { useEffect, useRef, useState } from "react";
import { groupItems, type Bucket } from "../../worker/core/group";
import { category, formatAttr, type Attrs } from "../../worker/core/categories";
import { api, type Item, type Person } from "./api";
import { errText } from "./auth";
import { PersonPick, WhenEdit } from "./capture";
import { ago, todayBounds, when } from "./fmt";
import { Icon } from "./icons";
import { Back, Empty, SectionH, Sheet, haptic, peopleChanged, tappable } from "./ui";
import { offerUndo } from "./undo";
import { Attachments } from "./files";
import { Steps } from "./lists";

const LABELS: Record<Bucket, string> = { overdue: "Overdue", today: "Today", upcoming: "Coming up", anytime: "Anytime", snoozed: "Snoozed" };

/** How far a row must be dragged sideways to count as a swipe, in pixels. */
const SWIPE_AT = 80;

export function iconFor(item: Pick<Item, "subtype" | "from_reminder" | "kind">): string {
  const c = category(item.subtype);
  if (c) return c.icon;
  if (item.from_reminder) return "bell";
  return item.kind === "event" ? "calendar" : item.kind === "note" ? "known" : "check";
}

export function ItemRow({ item, onChange }: { item: Item; onChange: () => void }) {
  const [menu, setMenu] = useState(false);
  const [done, setDone] = useState(item.status !== "open");
  // The tick is shown at once, then the row follows the server: a repeating item that moved to its next date, an
  // undo, or a failed request must not leave it looking done.
  useEffect(() => {
    // updated_at is what moves when a repeating item rolls on: its status stays "open".
    void item.updated_at;
    setDone(item.status !== "open");
  }, [item.status, item.updated_at]);
  const [picking, setPicking] = useState(false);
  async function act(action: string, preset?: string, until?: string) {
    haptic();
    if (action === "done") setDone(true);
    if (action === "reopen") setDone(false);
    setMenu(false);
    setPicking(false);
    try {
      await api(`/api/items/${item.id}/act`, { body: { action, preset, until } });
      offerUndo(item.id, action, onChange);
    } catch {
      setDone(item.status !== "open");
    } finally {
      onChange();
    }
  }
  // Swipe right to finish, left for snooze options, like Mail and Reminders. Only a clearly sideways drag counts,
  // so scrolling the list still works.
  const [dx, setDx] = useState(0);
  const touch = useRef<{ x: number; y: number; side: boolean | null } | null>(null);
  const canSwipe = item.status === "open";
  const swipe = {
    onTouchStart: (e: React.TouchEvent) => {
      if (!canSwipe) return;
      touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, side: null };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = touch.current;
      if (!t) return;
      const mx = e.touches[0].clientX - t.x;
      const my = e.touches[0].clientY - t.y;
      if (t.side === null && Math.abs(mx) + Math.abs(my) > 10) t.side = Math.abs(mx) > Math.abs(my) * 1.5;
      if (t.side) setDx(Math.max(-120, Math.min(120, mx)));
    },
    onTouchEnd: () => {
      const d = dx;
      touch.current = null;
      setDx(0);
      if (d > SWIPE_AT) void act("done");
      else if (d < -SWIPE_AT) setMenu(true);
    },
  };
  const c = category(item.subtype);
  const w = when(item);
  return (
    <li
      className={`irow ${done ? "done" : item.status}${dx > SWIPE_AT ? " swipe-done" : dx < -SWIPE_AT ? " swipe-snooze" : ""}`}
      style={dx ? { transform: `translateX(${dx}px)`, transition: "none" } : undefined}
      {...swipe}
    >
      {item.status === "open" ? (
        <button className={done ? "check done" : "check"} aria-label={item.recurrence ? "Done for now" : "Done"} onClick={() => act("done")}>
          <Icon name="check" size={16} />
        </button>
      ) : (
        <button className="check done" aria-label="Reopen" onClick={() => act("reopen")}>
          <Icon name="check" size={16} />
        </button>
      )}
      <a className="body" href={`#/item/${item.id}`}>
        <span className="title">{item.title}</span>
        <span className="meta">
          {c && (
            <span className={`tint g-${c.group}`}>
              <Icon name={c.icon} size={14} />
              {/* Alone, an icon reads as a glitch: name the category when nothing else is shown. */}
              {!w && !item.recurrence_text && !item.for_person && !item.requested_by && !item.place_hint && !item.status_line && <> {c.label}</>}
            </span>
          )}
          {w && <span>{w}</span>}
          {item.recurrence_text && (
            <span>
              <Icon name="repeat" size={13} /> {item.recurrence_text}
            </span>
          )}
          {item.for_person && <span>for {item.for_person.name}</span>}
          {item.requested_by && <span>from {item.requested_by.name}</span>}
          {item.place_hint && <span>{item.place_hint}</span>}
          {item.status_line && <span className={`tone-${item.status_line.tone}`}>{item.status_line.text}</span>}
        </span>
      </a>
      {item.status === "open" && (
        <button className="iconbtn" aria-label="More" onClick={() => setMenu(true)}>
          <Icon name="more" />
        </button>
      )}
      {menu && (
        <Sheet title={item.title} onClose={() => setMenu(false)}>
          <div className="actions">
            <button className="action" onClick={() => act("snooze", "1h")}>
              <Icon name="clock" /> In 1 hour
            </button>
            <button className="action" onClick={() => act("snooze", "evening")}>
              <Icon name="snooze" /> This evening
            </button>
            <button className="action" onClick={() => act("snooze", "tomorrow")}>
              <Icon name="today" /> Tomorrow morning
            </button>
            <button className="action" onClick={() => act("snooze", "weekend")}>
              <Icon name="calendar" /> This weekend
            </button>
            <button className="action" onClick={() => act("snooze", "next_week")}>
              <Icon name="calendar" /> Next week
            </button>
            <button className="action" onClick={() => (setMenu(false), setPicking(true))}>
              <Icon name="clock" /> Pick a date and time…
            </button>
            <button className="action danger" onClick={() => act("dismiss")}>
              <Icon name="x" /> Drop it
            </button>
          </div>
        </Sheet>
      )}
      {picking && (
        <Sheet title="Snooze until" onClose={() => setPicking(false)}>
          <SnoozePicker onPick={(iso) => act("snooze", undefined, iso)} />
        </Sheet>
      )}
    </li>
  );
}

/** A day and a time for a snooze. Defaults to tomorrow at 9; must be in the future. */
export function SnoozePicker({ onPick }: { onPick: (iso: string) => void }) {
  const t = new Date(Date.now() + 86_400_000);
  const [day, setDay] = useState(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`);
  const [time, setTime] = useState("09:00");
  const [err, setErr] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const at = new Date(`${day}T${time || "09:00"}:00`);
        if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) return setErr("Pick a time in the future.");
        onPick(at.toISOString());
      }}
    >
      <div className="row">
        <label className="field">
          Day
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
        </label>
        <label className="field">
          Time
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {err && <p className="error">{err}</p>}
      <button className="btn primary block">Snooze</button>
    </form>
  );
}

export function ItemList({ items, onChange }: { items: Item[]; onChange: () => void }) {
  return (
    <ul className="list list-card">
      {items.map((i) => (
        <ItemRow key={i.id} item={i} onChange={onChange} />
      ))}
    </ul>
  );
}

export function OpenList({ items, onChange, only, emptyText, cap }: { items: Item[]; onChange: () => void; only?: Bucket[]; emptyText?: string; cap?: Partial<Record<Bucket, number>> }) {
  const [all, setAll] = useState<Partial<Record<Bucket, boolean>>>({});
  const { start, end } = todayBounds();
  const g = groupItems(items, new Date(), start, end);
  const order: Bucket[] = only ?? ["overdue", "today", "upcoming", "anytime", "snoozed"];
  const shown = order.filter((b) => g[b].length);
  if (!shown.length) return <Empty icon="check">{emptyText ?? "All clear."}</Empty>;
  return (
    <>
      {shown.map((b) => (
        <section key={b}>
          <SectionH count={g[b].length}>
            <span className={b === "overdue" ? "tone-bad" : undefined}>{LABELS[b]}</span>
          </SectionH>
          <ItemList items={cap?.[b] && !all[b] ? g[b].slice(0, cap[b]) : g[b]} onChange={onChange} />
          {cap?.[b] && g[b].length > cap[b]! && (
            <button className="btn ghost small" onClick={() => setAll({ ...all, [b]: !all[b] })} aria-expanded={!!all[b]}>
              {all[b] ? "Show fewer" : `Show all ${g[b].length}`}
            </button>
          )}
        </section>
      ))}
    </>
  );
}

export function DoneList() {
  const [items, setItems] = useState<Item[] | null>(null);
  const load = () => api<{ items: Item[] }>("/api/items?view=done").then((r) => setItems(r.items));
  useEffect(() => {
    load();
  }, []);
  if (!items) return <p className="muted center">Loading…</p>;
  if (!items.length) return <Empty icon="check">Nothing done yet.</Empty>;
  return <ItemList items={items} onChange={load} />;
}

export function ItemDetail({ id, people, onBack }: { id: string; people: Person[]; onBack: () => void }) {
  const [item, setItem] = useState<Item | null>(null);
  const [edit, setEdit] = useState<"" | "title" | "details" | "for" | "by" | "when" | "attrs">("");
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api<{ item: Item }>(`/api/items/${id}`)
      .then((r) => setItem(r.item))
      .catch((e) => setErr(errText(e)));
  }, [id]);

  async function patch(body: Record<string, unknown>) {
    try {
      const r = await api<{ item: Item }>(`/api/items/${id}`, { method: "PATCH", body });
      setItem(r.item);
      setEdit("");
      if ("for_person_name" in body || "requested_by_name" in body) peopleChanged();
    } catch (e) {
      setErr(errText(e));
    }
  }
  async function act(action: string) {
    haptic();
    try {
      const r = await api<{ item: Item }>(`/api/items/${id}/act`, { body: { action } });
      setItem(r.item);
      offerUndo(id, action, () => api<{ item: Item }>(`/api/items/${id}`).then((x) => setItem(x.item)));
    } catch (e) {
      setErr(errText(e));
    }
  }
  async function remove() {
    if (!confirm("Delete this item and its original note for good?")) return;
    try {
      await api(`/api/items/${id}`, { method: "DELETE" });
      onBack();
    } catch (e) {
      setErr(errText(e));
    }
  }

  if (!item) return <p className="muted center">{err || "Loading…"}</p>;
  const c = category(item.subtype);
  const attrs = (item.attrs ?? {}) as Attrs;
  return (
    <div className="detail">
      <Back onClick={onBack} />
      <div className="row">
        {c && (
          <span className={`badge-icon tint-bg g-${c.group}`}>
            <Icon name={c.icon} size={20} />
          </span>
        )}
        <span className="muted small">{c?.label ?? ({ task: "Task", note: "Note", event: "Event", fact: "Fact" } as Record<string, string>)[item.kind] ?? "Item"}</span>
      </div>
      {edit === "title" ? (
        <form
          className="edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) patch({ title: draft.trim() });
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus aria-label="Title" maxLength={200} />
          <div className="row">
            <button className="btn primary small">Save</button>
            <button type="button" className="btn ghost small" onClick={() => setEdit("")}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="row title-row">
          <h1 className="largetitle grow">{item.title}</h1>
          <button
            className="iconbtn"
            aria-label="Rename"
            onClick={() => {
              setDraft(item.title);
              setEdit("title");
            }}
          >
            <Icon name="pencil" size={20} />
          </button>
        </div>
      )}
      {item.status_line && <p className={`tone-${item.status_line.tone}`}>{item.status_line.text}</p>}

      <div className="card tight kv">
        <div className="k">When</div>
        <div className="v tap" {...tappable(() => setEdit("when"), "Change when")}>
          {when(item) ?? "—"}
          {item.recurrence_text ? ` · ${item.recurrence_text}` : ""}
        </div>
        {(c ? c.person : true) && (
          <>
            <div className="k">{c?.person ?? "For"}</div>
            <div className="v tap" {...tappable(() => setEdit("for"), `Change ${c?.person ?? "for"}`)}>
              {item.for_person?.name ?? "—"}
            </div>
          </>
        )}
        {(!c || c.subtype === "follow_up" || item.requested_by) && (
          <>
            <div className="k">Asked by</div>
            <div className="v tap" {...tappable(() => setEdit("by"), "Change who asked")}>
              {item.requested_by?.name ?? "—"}
            </div>
          </>
        )}
        {item.thing && (
          <>
            <div className="k">About</div>
            <div className="v">
              <a href={`#/thing/${item.thing.id}`}>{item.thing.name}</a>
            </div>
          </>
        )}
        {c?.fields
          .filter((f) => attrs[f.key] != null)
          .map((f) => (
            <FieldRow key={f.key} label={f.label} value={formatAttr(f, attrs[f.key])} url={f.type === "url" ? String(attrs[f.key]) : null} phone={f.type === "phone" ? String(attrs[f.key]) : null} />
          ))}
        {item.place_hint && (
          <>
            <div className="k">Place</div>
            <div className="v">{item.place_hint}</div>
          </>
        )}
        <div className="k">Details</div>
        <div
          className="v tap prewrap"
          {...tappable(() => {
            setDraft(item.details ?? "");
            setEdit("details");
          }, "Edit details")}
        >
          {item.details ?? "—"}
        </div>
        <div className="k">Captured</div>
        <div className="v">{ago(item.created_at)}</div>
      </div>
      {c && (
        <button className="btn block" onClick={() => setEdit("attrs")}>
          Edit {c.label.toLowerCase()} details
        </button>
      )}

      {edit === "details" && (
        <Sheet title="Details" onClose={() => setEdit("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              patch({ details: draft || null });
            }}
          >
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={5} autoFocus />
            <button className="btn primary block">Save</button>
          </form>
        </Sheet>
      )}
      {edit === "when" && (
        <Sheet title="When" onClose={() => setEdit("")}>
          <WhenEdit item={item} onSave={patch} />
        </Sheet>
      )}
      {edit === "for" && (
        <Sheet title={c?.person ?? "For"} onClose={() => setEdit("")}>
          <PersonPick people={people} value={item.for_person?.name ?? null} onSave={(v) => patch({ for_person_name: v ?? "" })} />
        </Sheet>
      )}
      {edit === "by" && (
        <Sheet title="Asked by" onClose={() => setEdit("")}>
          <PersonPick people={people} value={item.requested_by?.name ?? null} onSave={(v) => patch({ requested_by_name: v ?? "" })} />
        </Sheet>
      )}
      {edit === "attrs" && c && (
        <Sheet title={`${c.label} details`} onClose={() => setEdit("")}>
          <AttrsForm
            subtype={c.subtype}
            initial={attrs}
            onSave={async (a) => {
              try {
                const r = await api<{ item: Item }>(`/api/life/items/${id}`, { method: "PATCH", body: { attrs: a } });
                setItem(r.item);
                setEdit("");
              } catch (e) {
                setErr(errText(e));
              }
            }}
          />
        </Sheet>
      )}
      <Steps itemId={id} />
      <Attachments itemId={id} />
      {err && <p className="error">{err}</p>}
      <div className="stack">
        {item.status === "open" ? (
          <button className="btn primary block" onClick={() => act("done")}>
            <Icon name="check" /> {item.recurrence ? "Done for this time" : item.subtype === "debt" ? "Mark settled" : "Mark done"}
          </button>
        ) : (
          <button className="btn block" onClick={() => act("reopen")}>
            Reopen
          </button>
        )}
        <button className="btn ghost danger" onClick={remove}>
          <Icon name="trash" size={18} /> Delete for good
        </button>
      </div>
    </div>
  );
}

/** The site's name for a saved link, or null when it is not a web address (then it is shown as plain text). */
function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : null;
  } catch {
    return null;
  }
}

function FieldRow({ label, value, url, phone }: { label: string; value: string; url: string | null; phone: string | null }) {
  const host = url ? hostOf(url) : null;
  return (
    <>
      <div className="k">{label}</div>
      <div className="v">
        {url && host ? (
          <a href={url} target="_blank" rel="noopener noreferrer nofollow">
            {host}
          </a>
        ) : phone ? (
          <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{value}</a>
        ) : (
          value
        )}
      </div>
    </>
  );
}

/** A form generated from the category registry. Money is entered as text ("$40", "12,50 EUR"). */
export function AttrsForm({ subtype, initial, onSave, submitLabel = "Save" }: { subtype: string; initial: Attrs; onSave: (a: Record<string, unknown>) => void; submitLabel?: string }) {
  const c = category(subtype)!;
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries(c.fields.map((f) => [f.key, initial[f.key] == null ? "" : f.type === "money" ? formatAttr(f, initial[f.key]) : String(initial[f.key])])),
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim() !== "")));
      }}
    >
      {c.fields.map((f) => (
        <label className="field" key={f.key}>
          {f.label}
          {f.required ? " *" : ""}
          {f.type === "enum" ? (
            <select value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })}>
              <option value="">—</option>
              {f.options!.map((o) => (
                <option key={o} value={o}>
                  {f.optionLabels?.[o] ?? o}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={f.type === "date" ? "date" : f.type === "number" ? "number" : f.type === "url" ? "url" : f.type === "phone" ? "tel" : "text"}
              inputMode={f.type === "money" ? "decimal" : f.type === "number" ? "numeric" : undefined}
              value={v[f.key]}
              placeholder={f.placeholder ?? (f.type === "money" ? "e.g. 40 or 40 EUR" : undefined)}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            />
          )}
        </label>
      ))}
      <button className="btn primary block">{submitLabel}</button>
    </form>
  );
}
