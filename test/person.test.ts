// A person's page gathers their dates, what's open with them, gift ideas, money and facts; the welcome guide's quick
// add makes a birthday that shows up there.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { Cipher } from "../worker/lib/crypto";
import { Repo } from "../worker/repo";
import { createLifeItem, personOverview } from "../worker/routes/life";
import { addFact, createPerson } from "../worker/routes/profile";
import { makeD1 } from "./d1-shim";

const TZ = "America/Chicago";
const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let repo: Repo;
const post = (body: unknown) => new Request("https://m.test/x", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://m.test" }, body: JSON.stringify(body) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response): Promise<any> => r.json();

beforeEach(async () => {
  repo = new Repo({ DB: makeD1() } as unknown as Env, await Cipher.fromSecret(KEY), TZ);
});

describe("person page", () => {
  it("gathers dates, open items, gift ideas, money owed and facts for one person only", async () => {
    const emma = (await j(await createPerson(repo, post({ name: "Emma", relation: "daughter", aliases: ["daughter"] })))).person;
    const mike = (await j(await createPerson(repo, post({ name: "Mike", relation: "friend" })))).person;
    // A birthday a few days from now, as the welcome guide sends it.
    const soon = new Date(Date.now() + 5 * 86_400_000);
    const bday = `2015-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;
    await addFact(repo, post({ subject_type: "person", subject_id: emma.id, key: "birthday", value: bday, source: "told" }), TZ);
    await addFact(repo, post({ subject_type: "person", subject_id: emma.id, key: "shoe_size", value: "13", source: "told" }), TZ);
    await createLifeItem(repo, post({ title: "Sign the school form", for_person_name: "Emma" }), TZ);
    await createLifeItem(repo, post({ subtype: "gift_idea", title: "Blue Lego set", for_person_name: "Emma" }), TZ);
    await createLifeItem(repo, post({ subtype: "debt", title: "Lent Emma money", for_person_name: "Emma", attrs: { amount: "$20", direction: "they_owe_me" } }), TZ);
    await createLifeItem(repo, post({ title: "Return Mike's drill", for_person_name: "Mike" }), TZ);

    const d = await j(await personOverview(repo, emma.id, TZ));
    expect(d.person.name).toBe("Emma");
    expect(d.dates).toHaveLength(1);
    expect(d.dates[0].key).toBe("birthday");
    expect(d.dates[0].days).toBeGreaterThanOrEqual(4);
    expect(d.dates[0].days).toBeLessThanOrEqual(6);
    expect(d.open.map((i: { title: string }) => i.title)).toEqual(["Sign the school form"]);
    expect(d.gifts.map((i: { title: string }) => i.title)).toEqual(["Blue Lego set"]);
    expect(d.balances).toEqual([{ cur: "USD", minor: 2000, count: 1 }]);
    expect(d.facts.map((f: { key: string; value: string }) => `${f.key}=${f.value}`).sort()).toEqual([`birthday=${bday}`, "shoe_size=13"]);

    const m = await j(await personOverview(repo, mike.id, TZ));
    expect(m.open.map((i: { title: string }) => i.title)).toEqual(["Return Mike's drill"]);
    expect(m.facts).toEqual([]);
  });

  it("404s for someone unknown", async () => {
    await expect(personOverview(repo, "01J00000000000000000000000", TZ)).rejects.toThrow();
  });
});
