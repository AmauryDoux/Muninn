import { formatAttr } from "../../worker/core/categories";
import { useEffect, useState } from "react";
import { api, type Person } from "./api";
import { errText } from "./auth";
import { ago } from "./fmt";
import { Icon } from "./icons";
import { Sheet } from "./ui";

interface Fact {
  id: string;
  subject_type: string;
  subject_id: string | null;
  key: string;
  value: string;
  source: string;
  review_after: string | null;
  created_at: string;
}
interface Pattern {
  id: string;
  key: string;
  value_json: string;
  sample_size: number;
  computed_at: string;
  active: number;
}

/** "shoe_size" → "Shoe size". */
export function factLabel(key: string): string {
  const t = key.replace(/_/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const SOURCES: Record<string, string> = { told: "You told me", asked: "You answered", chat: "From a chat", inferred: "I worked it out" };
export function sourceLabel(source: string): string {
  return SOURCES[source] ?? "Saved";
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SNOOZE_NAMES: Record<string, string> = { "1h": "for an hour", evening: "to the evening", tomorrow: "to tomorrow", weekend: "to the weekend", next_week: "to next week" };
const pct = (x: unknown) => (typeof x === "number" ? `${Math.round(x * 100)}%` : "");

/** A pattern as a sentence. Unknown ones get a neutral line rather than their raw data. */
export function patternText(key: string, valueJson: string): string {
  let v: Record<string, unknown> = {};
  try {
    v = JSON.parse(valueJson) as Record<string, unknown>;
  } catch {
    /* shown neutrally below */
  }
  switch (key) {
    case "done_hour": {
      const h = Number(v.hour);
      if (!Number.isFinite(h)) break;
      const at = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });
      return `You usually get things done around ${at} (${pct(v.share)} of the time).`;
    }
    case "errand_day": {
      const name = typeof v.name === "string" ? v.name : WEEKDAY_NAMES[Number(v.weekday)];
      if (!name) break;
      return `You usually run errands on ${name} (${pct(v.share)} of the time).`;
    }
    case "errand_trips":
      if (typeof v.per_week !== "number") break;
      return `You make about ${v.per_week} errand trip${v.per_week === 1 ? "" : "s"} a week.`;
    case "snooze_preset": {
      const what = SNOOZE_NAMES[String(v.preset)];
      if (!what) break;
      return `When you snooze, it's usually ${what} (${pct(v.share)} of the time).`;
    }
  }
  return "A habit I noticed in how you use Muninn.";
}

const RELATIONS = ["wife", "husband", "partner", "daughter", "son", "child", "mother", "father", "sister", "brother", "friend", "colleague", "boss", "neighbor", "other"];

/** "What I know about you": every fact and pattern with its source and date, each editable or deletable. */
export function Know({ onPeopleChanged, focus, onFocused }: { onPeopleChanged: () => void; focus?: string | null; onFocused?: () => void }) {
  const [data, setData] = useState<{ people: Person[]; facts: Fact[]; patterns: Pattern[] } | null>(null);
  const [err, setErr] = useState("");
  const load = () =>
    api<{ people: Person[]; facts: Fact[]; patterns: Pattern[] }>("/api/know")
      .then(setData)
      .catch((e) => setErr(errText(e)));
  useEffect(() => {
    load();
  }, []);

  // Opened from search on a person: scroll to them once the list is there.
  useEffect(() => {
    if (!data || !focus) return;
    document.getElementById(`person-${focus}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    onFocused?.();
  }, [data, focus, onFocused]);
  if (!data) return <p className="muted center">{err || "Loading…"}</p>;
  const factsFor = (type: string, id: string | null) => data.facts.filter((f) => f.subject_type === type && f.subject_id === id);
  const reload = () => {
    load();
    onPeopleChanged();
  };

  return (
    <div>
      <h2>What I know about you</h2>
      <section className="card">
        <h3>You</h3>
        <Facts facts={factsFor("me", null)} onChange={load} />
        <AddFact subjectType="me" subjectId={null} onAdded={load} />
      </section>
      {data.people
        .filter((p) => p.relation !== "self")
        .map((p) => (
          <PersonCard key={p.id} person={p} facts={factsFor("person", p.id)} others={data.people.filter((o) => o.id !== p.id && o.relation !== "self")} onChange={reload} />
        ))}
      <AddPerson onAdded={reload} />
      <section className="card">
        <h3>Habits I noticed</h3>
        {data.patterns.length ? (
          <ul className="plain">
            {data.patterns.map((p) => (
              <li key={p.id}>
                <span className={p.active ? "" : "muted"}>{patternText(p.key, p.value_json)}</span> <span className="muted small">Based on {p.sample_size} times, updated {ago(p.computed_at)}.</span>{" "}
                <button className="btn ghost small" onClick={() => api(`/api/patterns/${p.id}`, { method: "PATCH", body: { active: !p.active } }).then(load)}>
                  {p.active ? "Don't use this" : "Use this again"}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">Nothing yet. After a few weeks I'll notice your habits here, like which day you usually run errands, and use them to time reminders.</p>
        )}
      </section>
    </div>
  );
}

function Facts({ facts, onChange }: { facts: Fact[]; onChange: () => void }) {
  const [editing, setEditing] = useState<Fact | null>(null);
  if (!facts.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <>
      <ul className="plain facts">
        {facts.map((f) => (
          <li key={f.id}>
            <span>
              <strong>{factLabel(f.key)}</strong>: {/^(\d{4}|-)-\d{2}-\d{2}$/.test(f.value) ? formatAttr({ key: f.key, label: f.key, type: "date" }, f.value) : f.value}
            </span>
            <span className="muted small">
              {sourceLabel(f.source)}, {ago(f.created_at)}
            </span>
            <button className="btn ghost small" onClick={() => setEditing(f)} aria-label={`Edit ${factLabel(f.key)}`}>
              <Icon name="pencil" size={16} /> Edit
            </button>
          </li>
        ))}
      </ul>
      {editing && <FactSheet fact={editing} onClose={() => setEditing(null)} onChange={onChange} />}
    </>
  );
}

/** Edit or delete one fact, in a sheet like the rest of the app. Delete asks first: it can't be undone. */
function FactSheet({ fact, onClose, onChange }: { fact: Fact; onClose: () => void; onChange: () => void }) {
  const [v, setV] = useState(fact.value);
  const [err, setErr] = useState("");
  const label = factLabel(fact.key);
  return (
    <Sheet title={label} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!v.trim()) return setErr("Type a value, or delete it.");
          try {
            await api(`/api/facts/${fact.id}`, { method: "PATCH", body: { value: v.trim() } });
            onChange();
            onClose();
          } catch (x) {
            setErr(errText(x));
          }
        }}
      >
        <label className="field">
          {label}
          <input value={v} onChange={(e) => setV(e.target.value)} autoFocus />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="btn primary block">Save</button>
        <button
          type="button"
          className="btn ghost danger block"
          onClick={async () => {
            if (!confirm(`Forget "${label}"? This can't be undone.`)) return;
            try {
              await api(`/api/facts/${fact.id}`, { method: "DELETE" });
              onChange();
              onClose();
            } catch (x) {
              setErr(errText(x));
            }
          }}
        >
          <Icon name="trash" size={18} /> Forget this
        </button>
      </form>
    </Sheet>
  );
}

function AddFact({ subjectType, subjectId, onAdded }: { subjectType: "me" | "person"; subjectId: string | null; onAdded: () => void }) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  return (
    <form
      className="row add"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!key.trim() || !value.trim()) return;
        await api("/api/facts", { body: { subject_type: subjectType, subject_id: subjectId, key, value, source: "told" } });
        setKey("");
        setValue("");
        onAdded();
      }}
    >
      <input placeholder="What (e.g. shoe size)" aria-label="What" value={key} onChange={(e) => setKey(e.target.value)} />
      <input placeholder="Answer (e.g. 8)" aria-label="Answer" value={value} onChange={(e) => setValue(e.target.value)} />
      <button className="btn">Add</button>
    </form>
  );
}

function PersonCard({ person, facts, others, onChange }: { person: Person; facts: Fact[]; others: Person[]; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [mergeInto, setMergeInto] = useState("");
  const [name, setName] = useState(person.name);
  const [aliases, setAliases] = useState(person.aliases.join(", "));
  const [relation, setRelation] = useState(person.relation);
  return (
    <section className="card" id={`person-${person.id}`}>
      {editing ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await api(`/api/people/${person.id}`, {
              method: "PATCH",
              body: { name, relation, aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean) },
            });
            setEditing(false);
            onChange();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} />
          <select value={relation} onChange={(e) => setRelation(e.target.value)}>
            {RELATIONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="aliases, comma separated" />
          <div className="row">
            <button className="btn primary">Save</button>
            <button type="button" className="btn ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn ghost small danger"
              onClick={async () => {
                if (confirm(`Forget ${person.name} and their facts?`)) {
                  await api(`/api/people/${person.id}`, { method: "DELETE" });
                  onChange();
                }
              }}
            >
              Forget person
            </button>
          </div>
          {others.length > 0 && (
            <div className="row">
              <select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} aria-label="Same person as">
                <option value="">Same person as…</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn small"
                disabled={!mergeInto}
                onClick={async () => {
                  const into = others.find((o) => o.id === mergeInto);
                  if (!into || !confirm(`Merge ${person.name} into ${into.name}? Their notes, facts and reminders move to ${into.name}.`)) return;
                  await api(`/api/people/${person.id}/merge`, { body: { into: into.id } });
                  setEditing(false);
                  onChange();
                }}
              >
                Merge
              </button>
            </div>
          )}
        </form>
      ) : (
        <div className="row">
          <h3 className="grow">
            {person.name}
            <span className="muted small">
              {" · "}
              {[person.relation, ...person.aliases.filter((a) => a.toLowerCase() !== person.relation.toLowerCase() && a.toLowerCase() !== person.name.toLowerCase())].join(", ")}
            </span>
          </h3>
          <button className="btn ghost small" onClick={() => setEditing(true)} aria-label={`Edit ${person.name}`}>
            <Icon name="pencil" size={16} /> Edit
          </button>
        </div>
      )}
      <Facts facts={facts} onChange={onChange} />
      <AddFact subjectType="person" subjectId={person.id} onAdded={onChange} />
    </section>
  );
}

function AddPerson({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState("");
  const [relation, setRelation] = useState("other");
  return (
    <form
      className="card row add"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        await api("/api/people", { body: { name, relation, aliases: relation !== "other" ? [relation] : [] } });
        setName("");
        onAdded();
      }}
    >
      <input placeholder="Add a person" value={name} onChange={(e) => setName(e.target.value)} />
      <select value={relation} onChange={(e) => setRelation(e.target.value)}>
        {RELATIONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <button className="btn">Add</button>
    </form>
  );
}
