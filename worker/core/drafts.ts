// Drafted texts and emails: the chat writes them, the user sends them from their own Messages or Mail.

export interface DraftView {
  channel: "text" | "email";
  /** Who it is for, as shown on the card ("Emma"), or "" when not said. */
  to: string;
  /** A phone number or email address from what the user told Muninn, or "" (they pick the contact in the app). */
  address: string;
  subject: string;
  body: string;
}

const PHONE_KEY = /(phone|mobile|cell|number)/;
const EMAIL_KEY = /(e_?mail)/;
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

/** The address to prefill from a person's remembered facts, newest first; "" when none fits. */
export function addressFrom(facts: { key: string; value: string }[], channel: DraftView["channel"]): string {
  for (const f of facts) {
    const v = f.value.trim();
    if (channel === "email" && EMAIL_KEY.test(f.key) && EMAIL.test(v)) return v;
    if (channel === "text" && PHONE_KEY.test(f.key) && !EMAIL_KEY.test(f.key)) {
      const digits = v.replace(/[^\d+]/g, "");
      if (/^\+?\d{6,15}$/.test(digits)) return digits;
    }
  }
  return "";
}

/**
 * The link that opens the draft in Messages or Mail. Nothing is sent until the user taps Send there.
 * iPhone's Messages reads "sms:NUMBER&body=", other phones "sms:NUMBER?body=".
 */
export function draftHref(d: Pick<DraftView, "channel" | "address" | "subject" | "body">, ios: boolean): string {
  const enc = encodeURIComponent;
  if (d.channel === "email") {
    const q = [d.subject ? `subject=${enc(d.subject)}` : "", d.body ? `body=${enc(d.body)}` : ""].filter(Boolean).join("&");
    return `mailto:${d.address ? enc(d.address).replace(/%40/g, "@") : ""}${q ? `?${q}` : ""}`;
  }
  return `sms:${d.address}${d.body ? `${ios ? "&" : "?"}body=${enc(d.body)}` : ""}`;
}
