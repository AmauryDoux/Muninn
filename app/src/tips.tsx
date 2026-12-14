// Proactive tips: each shows why ("because you told me ...") and has act / later / dismiss.
import { useState } from "react";
import { api, type Tip } from "./api";
import { Icon } from "./icons";
import { DOMAIN_NOTE, Disclaimer, haptic } from "./ui";

/** Rules whose body is only a summary of their steps: the steps are shown instead. */
const STEP_BODY = new Set(["date_prep", "holiday_prep", "event_prep", "trip_prep"]);

/** The top suggestion in full; the others wait behind one line, so Today isn't a wall of cards. */
export function Tips({ tips, onChange }: { tips: Tip[]; onChange: () => void }) {
  const [more, setMore] = useState(false);
  if (!tips.length) return null;
  const shown = more ? tips : tips.slice(0, 1);
  return (
    <div className="tips" aria-label="Suggestions">
      {shown.map((t, i) => (
        <TipCard key={t.id} tip={t} onChange={onChange} open={i === 0} />
      ))}
      {tips.length > 1 && (
        <button className="btn ghost small" onClick={() => setMore(!more)} aria-expanded={more}>
          {more ? "Fewer suggestions" : `${tips.length - 1} more suggestion${tips.length > 2 ? "s" : ""}`}
        </button>
      )}
    </div>
  );
}

/** The first suggestion is shown whole; the others show their title and first step until tapped. */
function TipCard({ tip, onChange, open: startOpen }: { tip: Tip; onChange: () => void; open: boolean }) {
  const [why, setWhy] = useState(false);
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(startOpen);
  const steps = tip.steps ?? [];
  async function act(action: "act" | "snooze" | "dismiss") {
    haptic();
    setGone(true);
    try {
      await api(`/api/tips/${tip.id}`, { body: { action } });
    } finally {
      onChange();
    }
    if (action === "act" && tip.item_id) location.hash = `#/item/${tip.item_id}`;
  }
  if (gone) return null;
  const kicker = STEP_BODY.has(tip.rule) ? "Plan" : tip.rule === "assistant" ? "For you" : "Suggestion";
  if (!open) {
    const first = steps.find((x) => x.when !== "Idea");
    return (
      <button className="card tip compact" onClick={() => setOpen(true)} aria-expanded={false}>
        <span className="kicker">
          <Icon name="sparkle" size={14} /> {kicker}
        </span>
        <span className="t">{tip.wording ?? tip.title}</span>
        {first ? (
          <span className="b">
            <b>{first.when}:</b> {first.text}
          </span>
        ) : (
          <span className="b">{tip.body}</span>
        )}
        <Icon name="chevronRight" size={18} />
      </button>
    );
  }
  return (
    <article className="card tip hero">
      <div className="kicker">
        <Icon name="sparkle" size={14} /> {kicker}
      </div>
      {!tip.wording && <p className="t">{tip.title}</p>}
      {(tip.wording || !STEP_BODY.has(tip.rule) || !steps.length) && <p className="b">{tip.wording ?? tip.body}</p>}
      {steps.length > 0 && (
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={i} className={s.when === "Idea" ? "idea" : undefined}>
              <span className="when">{s.when}</span>
              <span>{s.text}</span>
            </li>
          ))}
        </ol>
      )}
      {why && (
        <ul className="because">
          {tip.because.map((b, i) => (
            <li key={i}>
              <Icon name="known" size={14} />
              <span>Because {b.text}</span>
            </li>
          ))}
        </ul>
      )}
      {tip.domain !== "none" && DOMAIN_NOTE[tip.domain] && <Disclaimer text={DOMAIN_NOTE[tip.domain]} />}
      <div className="row">
        <button className="btn small primary" onClick={() => act("act")}>
          {tip.item_id ? "Open" : "Got it"}
        </button>
        <button className="btn small" onClick={() => setWhy(!why)} aria-expanded={why}>
          Why?
        </button>
        <span className="grow" />
        <button className="iconbtn" aria-label="Remind me next week" onClick={() => act("snooze")}>
          <Icon name="snooze" size={20} />
        </button>
        <button className="iconbtn" aria-label="Not useful, don't show again" onClick={() => act("dismiss")}>
          <Icon name="x" size={20} />
        </button>
      </div>
    </article>
  );
}
