// What's new: the notifications Muninn sent, newest first. Opening it marks them seen and clears the icon badge.
import { useEffect, useState } from "react";
import { api } from "./api";
import { setBadge } from "./badge";
import { ago } from "./fmt";
import { Back, Empty } from "./ui";
import { whyFor } from "./inboxroute";

export interface InboxEntry {
  id: string;
  at: string;
  title: string;
  body: string;
  url: string;
  tag: string;
  unread: boolean;
}

export function InboxScreen({ onBack, onOpen, onSeen }: { onBack: () => void; onOpen: (url: string) => void; onSeen: () => void }) {
  const [items, setItems] = useState<InboxEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    api<{ items: InboxEntry[] }>("/api/inbox")
      .then((r) => {
        if (!live) return;
        // Keep the unread markers for this visit, then mark everything seen.
        setItems(r.items);
        return api("/api/inbox/seen", { method: "POST", body: {} }).then(() => {
          setBadge(0);
          onSeen();
        });
      })
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [onSeen]);
  return (
    <div>
      <Back onClick={onBack} />
      <h1 className="largetitle">What's new</h1>
      {!items ? (
        <p className="muted center">Loading…</p>
      ) : !items.length ? (
        <Empty icon="bell">Nothing yet. Reminders, your morning brief and suggestions will show up here too.</Empty>
      ) : (
        <ul className="list-card inbox">
          {items.map((n) => (
            <li key={n.id}>
              <button className={`inbox-row${n.unread ? " unread" : ""}`} onClick={() => onOpen(n.url)}>
                {n.unread && <span className="dot" aria-label="new" />}
                <span className="inbox-text">
                  <span className="inbox-title">{n.title}</span>
                  {n.body && <span className="inbox-body">{n.body}</span>}
                  <span className="muted tiny">
                    {ago(n.at)} · {whyFor(n.tag).why}
                    {whyFor(n.tag).setting ? ` ${whyFor(n.tag).setting}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
