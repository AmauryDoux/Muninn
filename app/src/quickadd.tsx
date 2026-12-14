// Add a task by hand: title, when, who, repeat. For people who would rather tap than talk, and for "buy milk".
import { useState } from "react";
import { api, type Person } from "./api";
import { errText } from "./auth";
import { PersonInput, Sheet, haptic, peopleChanged } from "./ui";

const REPEATS: [string, string][] = [
  ["", "Does not repeat"],
  ["FREQ=DAILY", "Every day"],
  ["FREQ=WEEKLY", "Every week"],
  ["FREQ=MONTHLY", "Every month"],
  ["FREQ=YEARLY", "Every year"],
];

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function QuickAdd({ people, onClose, onAdded }: { people: Person[]; onClose: () => void; onAdded: () => void }) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [person, setPerson] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setErr("Give it a name.");
    if (time && !date) return setErr("Pick a day for that time.");
    if (repeat && !date) return setErr("Pick the first day it happens.");
    setBusy(true);
    setErr("");
    try {
      await api("/api/life/items", { body: { title: title.trim(), date: date || null, time: time || null, recurrence: repeat || null, for_person_name: person.trim() || null } });
      haptic();
      if (person.trim()) peopleChanged();
      onAdded();
      onClose();
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="New task" onClose={onClose}>
      <form onSubmit={save}>
        <label className="field">
          What
          <input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} placeholder="Buy milk" />
        </label>
        <div className="chips" role="group" aria-label="When">
          <button type="button" className={date === isoDay(today) ? "chip on" : "chip"} onClick={() => setDate(isoDay(today))}>
            Today
          </button>
          <button type="button" className={date === isoDay(tomorrow) ? "chip on" : "chip"} onClick={() => setDate(isoDay(tomorrow))}>
            Tomorrow
          </button>
          <button type="button" className={!date ? "chip on" : "chip"} onClick={() => (setDate(""), setTime(""), setRepeat(""))}>
            No date
          </button>
        </div>
        <div className="row">
          <label className="field">
            Day
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            Time (optional)
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <label className="field">
          Repeats
          <select value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            {REPEATS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          For someone (optional)
          <PersonInput people={people} value={person} onChange={setPerson} />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="btn primary block" disabled={busy}>
          Add
        </button>
        <p className="muted tiny center">Or just tell Muninn in the chat: "buy milk tomorrow".</p>
      </form>
    </Sheet>
  );
}
