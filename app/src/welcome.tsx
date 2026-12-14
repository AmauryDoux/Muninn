// The first few minutes: a short guide on Today until Muninn knows a few things, and example sentences to tap.
import { useState } from "react";
import { api, type Person } from "./api";
import { errText } from "./auth";
import { Icon } from "./icons";
import { haptic, peopleChanged } from "./ui";

const DONE_KEY = "muninn:welcome-done";

export const EXAMPLES = [
  "Remind me to call the dentist tomorrow at 10",
  "Emma's birthday is March 3",
  "Add eggs and milk to the grocery list",
  "The spare key is in the blue drawer",
  "Plan my Saturday",
];

/** Puts a sentence in the chat box and opens the chat, as if the user had typed it. */
export function sayInChat(text: string) {
  dispatchEvent(new CustomEvent("muninn:say", { detail: text }));
}

export function welcomeDismissed(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Shown on Today while Muninn is nearly empty (no people and fewer than 3 open items) and until dismissed.
 * Three steps, each skippable: the people who matter (with birthdays), a first thing to remember, and the rest.
 */
export function Welcome({ people, itemCount, onChange }: { people: Person[]; itemCount: number; onChange: () => void }) {
  const [gone, setGone] = useState(welcomeDismissed());
  const others = people.filter((p) => p.relation !== "self");
  if (gone || (others.length >= 2 && itemCount >= 3)) return null;
  const close = () => {
    try {
      localStorage.setItem(DONE_KEY, "1");
    } catch {
      /* private mode: hidden for this visit */
    }
    setGone(true);
  };
  return (
    <article className="card welcome">
      <div className="row">
        <h3 className="grow">Welcome to Muninn</h3>
        <button className="iconbtn" aria-label="Hide the welcome guide" onClick={close}>
          <Icon name="x" size={18} />
        </button>
      </div>
      <p className="small">Tell me things in your own words and I'll remind you at the right time, keep track of the people in your life, and plan your days. Two minutes to get going:</p>
      <ol className="welcome-steps">
        <li className={others.length ? "done" : ""}>
          <strong>Who matters to you?</strong>
          <span className="small muted">Add the people you buy gifts for or get asked to do things by. Birthdays become reminders and gift ideas.</span>
          <AddPersonQuick onAdded={onChange} />
          {others.length > 0 && <span className="small muted">Added: {others.map((p) => p.name).join(", ")}</span>}
        </li>
        <li className={itemCount ? "done" : ""}>
          <strong>Tell me one thing to remember.</strong>
          <span className="small muted">Tap one to try it, or type your own in the box below.</span>
          <div className="chips">
            {EXAMPLES.slice(0, 4).map((e) => (
              <button key={e} className="chip" onClick={() => sayInChat(e)}>
                {e}
              </button>
            ))}
          </div>
        </li>
        <li>
          <strong>Make it yours.</strong>
          <span className="small muted">
            Link your Google Calendar in <a href="?view=settings">Settings</a>, and pick the areas you want help with in <a href="?view=life">Life</a>.
          </span>
        </li>
      </ol>
      <button className="btn ghost small" onClick={close}>
        I'm all set
      </button>
    </article>
  );
}

const RELATIONS = ["partner", "wife", "husband", "daughter", "son", "mother", "father", "sister", "brother", "friend", "colleague", "boss", "other"];

function AddPersonQuick({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState("");
  const [relation, setRelation] = useState("partner");
  const [birthday, setBirthday] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <form
      className="welcome-person"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return setErr("Type their name.");
        setBusy(true);
        setErr("");
        try {
          const r = await api<{ person: Person }>("/api/people", { body: { name: name.trim(), relation, aliases: relation !== "other" ? [relation] : [] } });
          if (birthday) await api("/api/facts", { body: { subject_type: "person", subject_id: r.person.id, key: "birthday", value: birthday, source: "told" } });
          haptic();
          peopleChanged();
          setName("");
          setBirthday("");
          onAdded();
        } catch (x) {
          setErr(errText(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="row">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name" maxLength={80} />
        <select value={relation} onChange={(e) => setRelation(e.target.value)} aria-label="Who they are to you">
          {RELATIONS.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </div>
      <div className="row">
        <label className="field grow">
          Birthday (optional)
          <input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
        </label>
        <button className="btn primary" disabled={busy}>
          Add
        </button>
      </div>
      {err && <p className="error small">{err}</p>}
    </form>
  );
}
