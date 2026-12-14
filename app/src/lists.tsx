// Lists (groceries, packing, anything) and steps on an item. Tick as you go; "Clear ticked" after the shop.
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { errText } from "./auth";
import { Icon } from "./icons";
import { Back, Empty, SectionH, Sheet, haptic } from "./ui";

export interface ListSummary {
  id: string;
  name: string;
  kind: "shopping" | "packing" | "todo" | "other";
  open: number;
  total: number;
  preview: string[];
  /** Everyone in the household sees it. */
  shared?: boolean;
}
export interface Entry {
  id: string;
  text: string;
  done: boolean;
  position: number;
}

const ICON: Record<ListSummary["kind"], string> = { shopping: "box", packing: "briefcase", todo: "check", other: "known" };

/** The lists, newest-used first, with what's still on each. */
export function ListsScreen({ onBack, member }: { onBack: () => void; member?: boolean }) {
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState("");
  const load = useCallback(
    () =>
      api<{ lists: ListSummary[] }>("/api/lists")
        .then((r) => setLists(r.lists))
        .catch((e) => setErr(errText(e))),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div>
      {!member && <Back onClick={onBack} />}
      <div className="row">
        <h1 className="largetitle grow">{member ? "Our lists" : "Lists"}</h1>
        <button className="btn primary small" onClick={() => setAdding(true)}>
          <Icon name="plus" size={18} /> New list
        </button>
      </div>
      <p className="muted small">{member ? "Lists shared with the household. Anyone here can add and tick." : 'Or say it: "add eggs and milk to the grocery list".'}</p>
      {err && <p className="error">{err}</p>}
      {!lists ? <p className="muted center">Loading…</p> : <ListCards lists={lists} empty />}
      {adding && <NewList member={member} onClose={() => setAdding(false)} onMade={(id) => (location.hash = `#/list/${id}`)} />}
    </div>
  );
}

export function ListCards({ lists, empty }: { lists: ListSummary[]; empty?: boolean }) {
  if (!lists.length) return empty ? <Empty icon="check">No lists yet. Make one for groceries, a trip, or anything you collect.</Empty> : null;
  return (
    <ul className="list list-card">
      {lists.map((l) => (
        <li key={l.id} className="irow">
          <span className="badge-icon tint-bg">
            <Icon name={ICON[l.kind]} size={18} />
          </span>
          <a className="body" href={`#/list/${l.id}`}>
            <span className="title">{l.name}</span>
            <span className="meta">{l.shared ? "Shared · " : ""}{l.open ? `${l.open} to go${l.preview.length ? `: ${l.preview.join(", ")}${l.open > l.preview.length ? "…" : ""}` : ""}` : l.total ? "All done" : "Empty"}</span>
          </a>
          <Icon name="chevronRight" className="chev" size={18} />
        </li>
      ))}
    </ul>
  );
}

function NewList({ onClose, onMade, member }: { onClose: () => void; onMade: (id: string) => void; member?: boolean }) {
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [err, setErr] = useState("");
  return (
    <Sheet title="New list" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return setErr("Give it a name.");
          try {
            const r = await api<{ list: { id: string } }>("/api/lists", { body: { name: name.trim(), shared } });
            onClose();
            onMade(r.list.id);
          } catch (x) {
            setErr(errText(x));
          }
        }}
      >
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={80} placeholder="Groceries, Beach trip, Hardware store" />
        </label>
        <div className="chips">
          {["Groceries", "Packing", "Hardware store", "Gift shopping"].map((n) => (
            <button type="button" key={n} className="chip" onClick={() => setName(n)}>
              {n}
            </button>
          ))}
        </div>
        {!member && (
          <label className="checkline small">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with the household
          </label>
        )}
        {err && <p className="error">{err}</p>}
        <button className="btn primary block">Make list</button>
      </form>
    </Sheet>
  );
}

/** One list: add at the top, tick to move down, clear the ticked ones after the shop. */
export function ListScreen({ id, onBack, member }: { id: string; onBack: () => void; member?: boolean }) {
  const [data, setData] = useState<{ list: { id: string; name: string; shared?: boolean }; entries: Entry[] } | null>(null);
  const [err, setErr] = useState("");
  const [renaming, setRenaming] = useState(false);
  const load = useCallback(
    () =>
      api<{ list: { id: string; name: string; shared?: boolean }; entries: Entry[] }>(`/api/lists/${id}`)
        .then(setData)
        .catch((e) => setErr(errText(e))),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!data) return <p className="muted center">{err || "Loading…"}</p>;
  const open = data.entries.filter((e) => !e.done);
  const done = data.entries.filter((e) => e.done);
  return (
    <div>
      <Back onClick={onBack} label="Lists" />
      <div className="row title-row">
        <h1 className="largetitle grow">{data.list.name}</h1>
        {!member && (
          <button className="iconbtn" aria-label="Rename or delete" onClick={() => setRenaming(true)}>
            <Icon name="pencil" size={20} />
          </button>
        )}
      </div>
      {!member && (
        <button
          className="btn ghost small"
          onClick={() =>
            api(`/api/lists/${id}`, { method: "PATCH", body: { shared: !data.list.shared } })
              .then(load)
              .catch((e) => setErr(errText(e)))
          }
        >
          {data.list.shared ? "Shared with the household · Stop sharing" : "Share with the household"}
        </button>
      )}
      <AddEntries path={`/api/lists/${id}/entries`} placeholder="Add: eggs, milk, bread" onAdded={load} />
      {err && <p className="error">{err}</p>}
      {open.length ? <Entries entries={open} onChange={load} /> : <Empty icon="check">{done.length ? "Everything's ticked off." : "Nothing on this list yet."}</Empty>}
      {done.length > 0 && (
        <>
          <SectionH
            count={done.length}
            action={
              <button className="btn ghost small" onClick={() => api(`/api/lists/${id}/clear-done`, { method: "POST", body: {} }).then(load)}>
                Clear ticked
              </button>
            }
          >
            Ticked
          </SectionH>
          <Entries entries={done} onChange={load} />
        </>
      )}
      {renaming && <RenameList list={data.list} onClose={() => setRenaming(false)} onSaved={load} onDeleted={onBack} />}
    </div>
  );
}

function RenameList({ list, onClose, onSaved, onDeleted }: { list: { id: string; name: string }; onClose: () => void; onSaved: () => void; onDeleted: () => void }) {
  const [name, setName] = useState(list.name);
  const [err, setErr] = useState("");
  return (
    <Sheet title="List" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api(`/api/lists/${list.id}`, { method: "PATCH", body: { name } });
            onSaved();
            onClose();
          } catch (x) {
            setErr(errText(x));
          }
        }}
      >
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="btn primary block">Save</button>
        <button
          type="button"
          className="btn ghost danger block"
          onClick={async () => {
            if (!confirm(`Delete the list "${list.name}" and everything on it?`)) return;
            try {
              await api(`/api/lists/${list.id}`, { method: "DELETE" });
              onClose();
              onDeleted();
            } catch (x) {
              setErr(errText(x));
            }
          }}
        >
          <Icon name="trash" size={18} /> Delete list
        </button>
      </form>
    </Sheet>
  );
}

/** One line to add one or more entries ("eggs, milk" adds two). Stays focused for the next one. */
export function AddEntries({ path, placeholder, onAdded }: { path: string; placeholder: string; onAdded: () => void }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  return (
    <form
      className="row add-entry"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        try {
          const r = await api<{ added: Entry[]; skipped: string[] }>(path, { body: { text } });
          haptic();
          setText("");
          setNote(r.skipped.length ? `Already there: ${r.skipped.join(", ")}` : "");
          onAdded();
        } catch (x) {
          setNote(errText(x));
        }
      }}
    >
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label="Add to the list" maxLength={4000} enterKeyHint="done" />
      <button className="btn primary" aria-label="Add">
        <Icon name="plus" size={18} />
      </button>
      {note && <p className="muted small full">{note}</p>}
    </form>
  );
}

export function Entries({ entries, onChange }: { entries: Entry[]; onChange: () => void }) {
  return (
    <ul className="list list-card entries">
      {entries.map((e) => (
        <EntryRow key={e.id} e={e} onChange={onChange} />
      ))}
    </ul>
  );
}

function EntryRow({ e, onChange }: { e: Entry; onChange: () => void }) {
  const [done, setDone] = useState(e.done);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(e.text);
  async function toggle() {
    haptic();
    setDone(!done);
    try {
      await api(`/api/entries/${e.id}`, { method: "PATCH", body: { done: !done } });
    } finally {
      onChange();
    }
  }
  return (
    <li className={`irow ${done ? "done" : ""}`}>
      <button className={done ? "check done" : "check"} aria-label={done ? `Untick ${e.text}` : `Tick ${e.text}`} aria-pressed={done} onClick={toggle}>
        <Icon name="check" size={16} />
      </button>
      {editing ? (
        <form
          className="row grow"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (text.trim()) await api(`/api/entries/${e.id}`, { method: "PATCH", body: { text: text.trim() } });
            setEditing(false);
            onChange();
          }}
        >
          <input value={text} onChange={(x) => setText(x.target.value)} autoFocus maxLength={200} aria-label="Entry" />
          <button className="btn small primary">Save</button>
        </form>
      ) : (
        <button className="body linklike" onClick={() => setEditing(true)} aria-label={`Edit ${e.text}`}>
          <span className="title">{e.text}</span>
        </button>
      )}
      <button className="iconbtn" aria-label={`Remove ${e.text}`} onClick={() => api(`/api/entries/${e.id}`, { method: "DELETE" }).then(onChange)}>
        <Icon name="x" size={18} />
      </button>
    </li>
  );
}

/** Steps on an item ("Renew passport": photo, form, pay), shown on the item screen. */
export function Steps({ itemId }: { itemId: string }) {
  const [steps, setSteps] = useState<Entry[] | null>(null);
  const load = useCallback(
    () =>
      api<{ steps: Entry[] }>(`/api/items/${itemId}/steps`)
        .then((r) => setSteps(r.steps))
        .catch(() => setSteps([])),
    [itemId],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!steps) return null;
  const left = steps.filter((s) => !s.done).length;
  return (
    <section>
      <SectionH count={steps.length ? left : undefined}>Steps</SectionH>
      {steps.length > 0 && <Entries entries={steps} onChange={load} />}
      <AddEntries path={`/api/items/${itemId}/steps`} placeholder={steps.length ? "Add a step" : "Break it into steps: photo, form, pay"} onAdded={load} />
    </section>
  );
}
