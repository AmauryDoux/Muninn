// One person on one page: their dates, what's open with them, gift ideas, money, and what you know about them.
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "../../worker/core/money";
import { api, type Item, type Person } from "./api";
import { errText } from "./auth";
import { Icon } from "./icons";
import { ItemList } from "./items";
import { AddFact, Facts, type Fact } from "./know";
import { Back, Empty, SectionH, Sheet, peopleChanged } from "./ui";

interface Overview {
  person: Person;
  dates: { fact_id: string; key: string; label: string; date: string; days: number; age: number | null }[];
  open: Item[];
  gifts: Item[];
  balances: { cur: string; minor: number; count: number }[];
  done: Item[];
  facts: Fact[];
}

const RELATIONS = ["wife", "husband", "partner", "daughter", "son", "child", "mother", "father", "sister", "brother", "friend", "colleague", "boss", "neighbor", "other"];

/** "in 12 days", "tomorrow", "today". */
export function inDays(days: number): string {
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

export function PersonScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const [d, setD] = useState<(Overview & { facts: (Fact & { subject_type?: string })[] }) | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState(false);
  const load = useCallback(
    () =>
      api<Overview>(`/api/people/${id}/overview`)
        .then((x) => setD({ ...x, facts: x.facts.map((f) => ({ ...f, subject_type: "person", subject_id: id, review_after: null })) }))
        .catch((e) => setErr(errText(e))),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!d) return <p className="muted center">{err || "Loading…"}</p>;
  const p = d.person;
  const next = d.dates[0];
  return (
    <div>
      <Back onClick={onBack} />
      <div className="row title-row">
        <span className="badge-icon tint-bg avatar">
          <Icon name="user" size={22} />
        </span>
        <div className="grow">
          <h1 className="largetitle">{p.name}</h1>
          <p className="muted small">{p.relation === "other" ? "Someone you know" : p.relation.charAt(0).toUpperCase() + p.relation.slice(1)}</p>
        </div>
        <button className="iconbtn" aria-label={`Edit ${p.name}`} onClick={() => setEditing(true)}>
          <Icon name="pencil" size={20} />
        </button>
      </div>

      {next && (
        <div className="card notice">
          <p>
            <strong>
              {next.key === "birthday" ? `Birthday ${inDays(next.days)}` : `${next.label} ${inDays(next.days)}`}
              {next.age ? ` (turns ${next.age})` : ""}
            </strong>
            <span className="muted small"> · {new Date(`${next.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "long", day: "numeric" })}</span>
          </p>
          {next.key === "birthday" && next.days <= 30 && (
            <p className="small muted">{d.gifts.length ? `You have ${d.gifts.length} gift idea${d.gifts.length > 1 ? "s" : ""} saved below.` : `No gift ideas saved yet. Ask Muninn: "what should I get ${p.name}?"`}</p>
          )}
        </div>
      )}
      {d.dates.length > 1 && (
        <ul className="plain small">
          {d.dates.slice(1).map((x) => (
            <li key={x.fact_id}>
              {x.label} {inDays(x.days)}
            </li>
          ))}
        </ul>
      )}

      {d.balances.length > 0 && (
        <div className="card tight">
          {d.balances.map((b) => (
            <div key={b.cur} className="balance">
              <span>{b.minor > 0 ? `${p.name} owes you` : `You owe ${p.name}`}</span>
              <span className={`amt ${b.minor > 0 ? "tone-ok" : "tone-warn"}`}>{formatMoney({ minor: Math.abs(b.minor), cur: b.cur })}</span>
            </div>
          ))}
        </div>
      )}

      <SectionH count={d.open.length}>Open with {p.name}</SectionH>
      {d.open.length ? <ItemList items={d.open} onChange={load} /> : <p className="muted small">Nothing open. Say "{p.name} asked me to…" and it shows up here.</p>}

      <SectionH count={d.gifts.length}>Gift ideas</SectionH>
      {d.gifts.length ? <ItemList items={d.gifts} onChange={load} /> : <p className="muted small">When {p.name} mentions something they like, say "{p.name} likes…" and it's saved here.</p>}

      <section className="card">
        <h3>What I know about {p.name}</h3>
        <Facts facts={d.facts as Fact[]} onChange={load} />
        <AddFact subjectType="person" subjectId={p.id} onAdded={load} />
      </section>

      {d.done.length > 0 && (
        <>
          <SectionH count={d.done.length}>Done recently</SectionH>
          <ItemList items={d.done} onChange={load} />
        </>
      )}
      {!d.open.length && !d.gifts.length && !d.facts.length && !d.dates.length && <Empty icon="user">Tell me about {p.name}: their birthday, what they like, sizes, allergies.</Empty>}

      {editing && <EditPerson person={p} onClose={() => setEditing(false)} onSaved={load} onDeleted={onBack} />}
    </div>
  );
}

function EditPerson({ person, onClose, onSaved, onDeleted }: { person: Person; onClose: () => void; onSaved: () => void; onDeleted: () => void }) {
  const [name, setName] = useState(person.name);
  const [relation, setRelation] = useState(person.relation);
  const [aliases, setAliases] = useState(person.aliases.join(", "));
  const [err, setErr] = useState("");
  return (
    <Sheet title={person.name} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api(`/api/people/${person.id}`, { method: "PATCH", body: { name, relation, aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean) } });
            peopleChanged();
            onSaved();
            onClose();
          } catch (x) {
            setErr(errText(x));
          }
        }}
      >
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="field">
          Who they are to you
          <select value={relation} onChange={(e) => setRelation(e.target.value)}>
            {RELATIONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Other names you call them (comma separated)
          <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="Mom, Mum" />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="btn primary block">Save</button>
        <button
          type="button"
          className="btn ghost danger block"
          onClick={async () => {
            if (!confirm(`Forget ${person.name} and what you told me about them? Notes about them stay.`)) return;
            try {
              await api(`/api/people/${person.id}`, { method: "DELETE" });
              peopleChanged();
              onClose();
              onDeleted();
            } catch (x) {
              setErr(errText(x));
            }
          }}
        >
          <Icon name="trash" size={18} /> Forget {person.name}
        </button>
      </form>
    </Sheet>
  );
}
