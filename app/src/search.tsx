// Search as you type: notes, tasks, people and things. Word matching on the server, so no AI call and no wait.
import { useEffect, useRef, useState } from "react";
import { api, type Item } from "./api";
import { errText } from "./auth";
import { Icon } from "./icons";
import { ItemList } from "./items";
import { Back, Empty, SectionH } from "./ui";

interface Results {
  items: Item[];
  people: { id: string; name: string; relation: string }[];
  things: { id: string; name: string; location: string | null }[];
}

const RECENT_KEY = "muninn:recent-searches";

function recent(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[]).slice(0, 6);
  } catch {
    return [];
  }
}
function remember(q: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([q, ...recent().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 6)));
  } catch {
    /* private mode */
  }
}

export function SearchScreen({ onBack, onPerson }: { onBack: () => void; onPerson: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [r, setR] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const v = q.trim();
    if (!v) {
      setR(null);
      setErr("");
      return;
    }
    const n = ++seq.current;
    const t = setTimeout(() => {
      setBusy(true);
      api<Results>(`/api/search?q=${encodeURIComponent(v)}`)
        .then((x) => {
          if (n !== seq.current) return;
          setR(x);
          setErr("");
        })
        .catch((e) => n === seq.current && setErr(errText(e)))
        .finally(() => n === seq.current && setBusy(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q, tick]);

  const reload = () => setTick((n) => n + 1);
  const total = r ? r.items.length + r.people.length + r.things.length : 0;
  const past = recent();

  return (
    <div>
      <Back onClick={onBack} />
      <form
        className="searchbar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) remember(q.trim());
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <Icon name="search" size={18} />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search notes, tasks, people, things"
          aria-label="Search"
          autoFocus
          enterKeyHint="search"
          maxLength={200}
        />
        {busy && <span className="spinner" aria-label="Searching" />}
      </form>
      {err && <p className="error">{err}</p>}
      {!q.trim() ? (
        past.length ? (
          <>
            <SectionH>Recent searches</SectionH>
            <div className="chips">
              {past.map((p) => (
                <button key={p} className="chip" onClick={() => setQ(p)}>
                  {p}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="muted small">Type a word or two: a name, a store, "dentist", "spare key". To ask a question instead, use the chat.</p>
        )
      ) : r && !total && !busy ? (
        <Empty icon="search">Nothing matches "{q.trim()}". Try fewer words, or ask the chat.</Empty>
      ) : r ? (
        <>
          {r.people.length > 0 && (
            <>
              <SectionH count={r.people.length}>People</SectionH>
              <ul className="list list-card">
                {r.people.map((p) => (
                  <li key={p.id} className="irow">
                    <span className="badge-icon tint-bg">
                      <Icon name="user" size={18} />
                    </span>
                    <button className="body linklike" onClick={() => (remember(q.trim()), onPerson(p.id))}>
                      <span className="title">{p.name}</span>
                      <span className="meta">{p.relation === "other" ? "Person" : p.relation}</span>
                    </button>
                    <Icon name="chevronRight" className="chev" size={18} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {r.things.length > 0 && (
            <>
              <SectionH count={r.things.length}>Things</SectionH>
              <ul className="list list-card">
                {r.things.map((t) => (
                  <li key={t.id} className="irow">
                    <span className="badge-icon tint-bg">
                      <Icon name="box" size={18} />
                    </span>
                    <a className="body" href={`#/thing/${t.id}`} onClick={() => remember(q.trim())}>
                      <span className="title">{t.name}</span>
                      {t.location && <span className="meta">{t.location}</span>}
                    </a>
                    <Icon name="chevronRight" className="chev" size={18} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {r.items.length > 0 && (
            <>
              <SectionH count={r.items.length}>Notes and tasks</SectionH>
              <div onClick={() => remember(q.trim())}>
                <ItemList items={r.items} onChange={reload} />
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
