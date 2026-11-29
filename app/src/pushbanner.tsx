// Today: say plainly when this phone can't get reminders, and fix it in one tap where a tap can.
import { useEffect, useState } from "react";
import { api } from "./api";
import { errText } from "./auth";
import { bannerFor, devicePushState, enablePush, type PushState, type ServerIssue } from "./push";

const DISMISS_KEY = "muninn:push-banner-dismissed";
const DISMISS_MS = 7 * 86400_000;

function dismissedRecently(): boolean {
  try {
    const t = Number(localStorage.getItem(DISMISS_KEY) ?? "0");
    return Date.now() - t < DISMISS_MS;
  } catch {
    return false;
  }
}

export function PushBanner({ vapid }: { vapid: string | null }) {
  const [banner, setBanner] = useState<{ text: string; action: string | null } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (dismissedRecently()) return;
    let live = true;
    Promise.all([
      devicePushState(vapid).catch(() => ({ kind: "on" }) as PushState),
      api<{ push: { configured: boolean; keys_match: boolean | null } }>("/api/health").catch(() => null),
    ]).then(([state, h]) => {
      if (!live) return;
      const server: ServerIssue = vapid && h && !h.push.configured ? "no-private-key" : h?.push.keys_match === false ? "keys-mismatch" : null;
      setBanner(bannerFor(state, server));
    });
    return () => {
      live = false;
    };
  }, [vapid]);

  if (!banner) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      /* private mode: dismiss for this visit only */
    }
    setBanner(null);
  };
  const fix = async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await enablePush(vapid);
      if (r.ok) setBanner({ text: r.message, action: null });
      else setNote(r.message);
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card notice" role="status">
      <p className="small">{banner.text}</p>
      <div className="row">
        {banner.action && (
          <button className="btn primary small" disabled={busy} onClick={fix}>
            {banner.action}
          </button>
        )}
        <button className="btn ghost small" onClick={dismiss}>
          Not now
        </button>
      </div>
      {note && <p className="small">{note}</p>}
    </div>
  );
}
