// A text or email the chat drafted: the user can change the words, then send it from their own Messages or Mail.
import { useState } from "react";
import type { DraftView } from "../../worker/core/drafts";
import { draftHref } from "../../worker/core/drafts";
import { Icon } from "./icons";

const IOS = typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);

export function DraftCard({ d }: { d: DraftView }) {
  const [body, setBody] = useState(d.body);
  const [copied, setCopied] = useState(false);
  const app = d.channel === "email" ? "Mail" : "Messages";
  async function copy() {
    try {
      await navigator.clipboard.writeText(d.subject ? `${d.subject}\n\n${body}` : body);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="card action draft">
      <p className="small">
        <Icon name={d.channel === "email" ? "inbox" : "send"} size={14} /> {d.channel === "email" ? "Email" : "Text"}
        {d.to ? ` to ${d.to}` : ""}
        {d.address ? <span className="muted"> · {d.address}</span> : null}
      </p>
      {d.subject && <p className="small"><b>{d.subject}</b></p>}
      <textarea aria-label="Message" rows={Math.min(8, Math.max(3, Math.ceil(body.length / 40)))} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="row">
        <a className="btn primary small" href={draftHref({ ...d, body }, IOS)}>
          Open in {app}
        </a>
        <button type="button" className="btn ghost small" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="small muted">Nothing is sent until you tap Send in {app}.{!d.address && ` No saved ${d.channel === "email" ? "email address" : "number"} for ${d.to || "them"}: pick the contact there.`}</p>
    </div>
  );
}
