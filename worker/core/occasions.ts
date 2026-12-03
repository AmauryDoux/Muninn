// Occasion playbooks: what a thoughtful person actually does before and on a birthday, an anniversary or a holiday,
// for this person, given what Muninn knows about them. Pure: no I/O, no model.
//
// The plan depends on three things:
// - how close the person is (someone you live with gets a cake and a morning surprise; a parent far away gets a card
//   mailed in time and a call; a colleague gets a message),
// - how far away the day is (a phase: plan, prep, eve, day), so each phase is its own suggestion and acting on the
//   early one does not hide the morning-of one,
// - what the user told Muninn about them (likes, favourite cake or food, allergies, saved gift ideas).
import { addDays, type CivilDate } from "./civil";

export interface Step {
  /** When to do it, in plain words: "This morning", "Tonight", "By Sat 6 Dec". */
  when: string;
  text: string;
}

export type Circle = "household" | "family" | "friend" | "work" | "other";
export type Phase = "plan" | "prep" | "eve" | "day";

const KIDS = new Set(["daughter", "son", "child"]);
const PARTNER = new Set(["wife", "husband", "partner"]);

export function circleOf(relation: string): Circle {
  if (KIDS.has(relation) || PARTNER.has(relation)) return "household";
  if (["mother", "father", "sister", "brother"].includes(relation)) return "family";
  if (relation === "friend" || relation === "neighbor") return "friend";
  if (relation === "colleague" || relation === "boss") return "work";
  return "other";
}

export const isKid = (relation: string) => KIDS.has(relation);
export const isPartner = (relation: string) => PARTNER.has(relation);

/** Plan from 3 weeks out, prep in the last week, eve the day or two before, day on the day. Null outside. */
export function phaseOf(daysAway: number, planFrom = 21): Phase | null {
  if (daysAway < 0 || daysAway > planFrom) return null;
  if (daysAway === 0) return "day";
  if (daysAway <= 2) return "eve";
  if (daysAway <= 7) return "prep";
  return "plan";
}

export interface ProfileFact {
  id: string;
  key: string;
  value: string;
}

/** What Muninn knows about a person that matters for celebrating them. Built from their facts by key. */
export interface Profile {
  likes: ProfileFact[];
  cake: ProfileFact | null;
  food: ProfileFact | null;
  restaurant: ProfileFact | null;
  flowers: ProfileFact | null;
  avoid: ProfileFact[];
  dislikes: ProfileFact[];
}

const LIKE = /(^|_)(likes?|loves?|into|hobby|hobbies|interests?|wish(list)?|wants?|fan|favou?rites?)($|_)/;
const AVOID = /allerg|intoleran|celiac|coeliac|gluten|lactose|vegan|vegetarian|halal|kosher|diet/;
const DISLIKE = /dislike|hates?($|_)|not_into/;

export function profileOf(facts: ProfileFact[]): Profile {
  const p: Profile = { likes: [], cake: null, food: null, restaurant: null, flowers: null, avoid: [], dislikes: [] };
  for (const f of facts) {
    const k = f.key.toLowerCase();
    if (AVOID.test(k)) p.avoid.push(f);
    else if (DISLIKE.test(k)) p.dislikes.push(f);
    else if (/cake|dessert|sweet|flavou?r|ice_cream|pastry/.test(k)) p.cake ??= f;
    else if (/restaurant/.test(k)) p.restaurant ??= f;
    else if (/flower/.test(k)) p.flowers ??= f;
    else if (/food|dish|meal|cuisine/.test(k)) p.food ??= f;
    else if (LIKE.test(k)) p.likes.push(f);
  }
  return p;
}

/** Every fact a plan drew on, so the suggestion can say "because you told me ...". */
export function usedFacts(p: Profile): ProfileFact[] {
  return [...p.likes.slice(0, 3), p.cake, p.food, p.restaurant, p.flowers, ...p.avoid.slice(0, 2)].filter((f): f is ProfileFact => !!f);
}

const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const W = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function weekday(d: CivilDate): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}
export const shortDay = (d: CivilDate) => `${W[weekday(d)]} ${d.day} ${M[d.month - 1]}`;
export const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Ages people make a fuss about. */
export function isMilestone(age: number | null): boolean {
  if (age == null || age <= 0) return false;
  return [1, 13, 16, 18, 21].includes(age) || (age >= 30 && age % 10 === 0) || age === 75;
}

/** "(keep it nut-free: allergies = nuts)" for anything edible, or "". */
function avoidNote(p: Profile): string {
  if (!p.avoid.length) return "";
  return ` (mind ${list(p.avoid.slice(0, 2).map((a) => `${a.key.replace(/_/g, " ")}: ${a.value}`))})`;
}

export interface GiftContext {
  name: string;
  ideas: string[];
  profile: Profile;
  daysAway: number;
  today: CivilDate;
  /** Whether a gift is expected at all (not for a colleague's birthday). */
  wanted: boolean;
}

/** The gift step for the phase: saved ideas first, else likes, else how to find out. Null when no gift is due. */
export function giftStep(g: GiftContext): Step | null {
  if (!g.wanted) return null;
  const d = g.daysAway;
  const orderBy = addDays(g.today, Math.max(0, d - 5));
  if (d === 0) {
    return g.ideas.length ? { when: "Today", text: `Give ${g.name} the gift (${g.ideas[0]})` } : { when: "Today", text: `No gift saved for ${g.name}: flowers, a book or an experience voucher can be picked up the same day` };
  }
  const when = d >= 6 ? `By ${shortDay(orderBy)}` : d >= 3 ? "This week" : "Tomorrow at the latest";
  if (g.ideas.length) return { when, text: `Get ${list(g.ideas.slice(0, 2))}${d >= 6 ? " (order online by then so it arrives in time)" : ""}` };
  const likes = g.profile.likes.slice(0, 3).map((l) => l.value);
  if (likes.length) return { when, text: `Pick a gift around what ${g.name} likes: ${list(likes)}` };
  return { when, text: `Decide on a gift for ${g.name}. Ask someone close to them, or think back to what they mentioned lately` };
}

export interface BirthdayContext {
  name: string;
  relation: string;
  age: number | null;
  daysAway: number;
  date: CivilDate;
  today: CivilDate;
  profile: Profile;
  ideas: string[];
  /** Other kids in the household (to involve them in a partner's birthday), by name. */
  kids: string[];
  partner: string | null;
}

/** The steps for a birthday, for this phase. Ordered by when to do them. */
export function birthdaySteps(b: BirthdayContext): Step[] {
  const phase = phaseOf(b.daysAway);
  if (!phase) return [];
  const circle = circleOf(b.relation);
  const p = b.profile;
  const steps: Step[] = [];
  const cake = p.cake ? `${p.cake.value} cake` : "birthday cake";
  const eat = avoidNote(p);
  const gift = giftStep({ name: b.name, ideas: b.ideas, profile: p, daysAway: b.daysAway, today: b.today, wanted: circle !== "work" });
  const milestone = isMilestone(b.age);

  if (circle === "household") {
    const kid = isKid(b.relation);
    if (phase === "plan") {
      if (milestone) steps.push({ when: "This week", text: `${b.name} turns ${b.age}: worth something bigger. Settle on a party or outing and invite people now` });
      else if (kid) steps.push({ when: "This week", text: `Plan the celebration with ${b.name}: a party, friends over, or a day out` });
      else steps.push({ when: "This week", text: `Book a table${p.restaurant ? ` at ${p.restaurant.value}` : ""} for ${b.name}'s birthday${b.kids.length ? ", and a babysitter if it's just you two" : ""}` });
      if (gift) steps.push(gift);
    } else if (phase === "prep") {
      steps.push({ when: `By ${shortDay(addDays(b.date, -2))}`, text: `Order or plan to bake a ${cake}${eat}` });
      if (gift) steps.push(gift);
      if (!kid && b.kids.length) steps.push({ when: "This weekend", text: `Help ${list(b.kids)} make a card for ${b.name}` });
    } else if (phase === "eve") {
      steps.push({ when: b.daysAway === 1 ? "Today" : "Tomorrow", text: `Pick up the ${cake}, candles and a card${eat}` });
      if (gift) steps.push({ ...gift, text: `${gift.text}, and wrap it tonight` });
      steps.push(kid ? { when: "Tonight", text: `Decorate after ${b.name} is asleep: balloons, a banner, presents on the table` } : { when: "Tonight", text: `Plan the morning: breakfast in bed or ${b.name}'s favourite coffee` });
    } else {
      steps.push(
        kid
          ? { when: "This morning", text: `Wake ${b.name} with candles on the ${cake} or breakfast and sing` }
          : { when: "This morning", text: `Breakfast or coffee in bed for ${b.name}, with the card${b.kids.length ? ` from ${list(b.kids)} too` : ""}` },
      );
      if (gift) steps.push(gift);
      steps.push({ when: "Tonight", text: p.food ? `Dinner with ${b.name}'s favourite: ${p.food.value}${eat}` : p.restaurant ? `Dinner out at ${p.restaurant.value}` : `A special dinner, ${b.name}'s choice` });
    }
    return steps;
  }

  if (circle === "work") {
    if (phase === "eve" || phase === "prep") steps.push({ when: "Before the day", text: `If the team does a card or a cake for ${b.name}, sign or chip in` });
    if (phase === "day") steps.push({ when: "This morning", text: `Wish ${b.name} a happy birthday, in person or with a short message` });
    return steps;
  }

  // family, friend, other: often not living together, so things have to travel and calls matter.
  if (phase === "plan") {
    if (gift) steps.push(gift);
    if (milestone) steps.push({ when: "This week", text: `${b.name} turns ${b.age}. Ask whether a party is planned and keep the date free` });
  } else if (phase === "prep") {
    if (b.daysAway >= 4) steps.push({ when: "Today", text: `Mail a card to ${b.name} so it arrives on time` });
    if (gift) steps.push(gift);
    if (circle === "friend") steps.push({ when: "This week", text: `Suggest a drink or dinner with ${b.name} around the day` });
  } else if (phase === "eve") {
    if (gift) steps.push(gift);
    steps.push({ when: "Tomorrow", text: `Set a moment to call ${b.name}${b.kids.length && circle === "family" ? `, with ${list(b.kids)}` : ""}` });
  } else {
    steps.push(circle === "family" ? { when: "This morning", text: `Call ${b.name}${b.kids.length ? ` and put ${list(b.kids)} on to sing` : ""}` } : { when: "This morning", text: `Send ${b.name} a message, or call` });
    if (gift && b.ideas.length) steps.push(gift);
  }
  return steps;
}

export interface AnniversaryContext {
  partner: string;
  years: number | null;
  daysAway: number;
  date: CivilDate;
  today: CivilDate;
  profile: Profile;
  ideas: string[];
  hasKids: boolean;
}

export function anniversarySteps(a: AnniversaryContext): Step[] {
  const phase = phaseOf(a.daysAway);
  if (!phase) return [];
  const p = a.profile;
  const gift = giftStep({ name: a.partner, ideas: a.ideas, profile: p, daysAway: a.daysAway, today: a.today, wanted: true });
  const steps: Step[] = [];
  if (phase === "plan") {
    steps.push({ when: "This week", text: `Book dinner${p.restaurant ? ` at ${p.restaurant.value}` : ""}${a.hasKids ? " and a babysitter" : ""}` });
    if (a.years && a.years % 5 === 0) steps.push({ when: "This week", text: `${a.years} years is a big one: think about a weekend away` });
    if (gift) steps.push(gift);
  } else if (phase === "prep") {
    if (gift) steps.push(gift);
    steps.push({ when: "This week", text: `Buy a card${p.flowers ? ` and order ${p.flowers.value}` : " and flowers"}` });
    if (a.hasKids) steps.push({ when: "This week", text: "Confirm the babysitter" });
  } else if (phase === "eve") {
    if (gift) steps.push({ ...gift, text: `${gift.text}, and wrap it` });
    steps.push({ when: "Tonight", text: "Write the card" });
  } else {
    steps.push({ when: "This morning", text: `Give ${a.partner} the card${p.flowers ? ` and ${p.flowers.value}` : ""}` });
    steps.push({ when: "Tonight", text: p.restaurant ? `Dinner at ${p.restaurant.value}` : "Dinner together, phones away" });
  }
  return steps;
}

// ---- holidays ----

export interface HolidayPerson {
  id: string;
  name: string;
  relation: string;
  ideas: string[];
  profile: Profile;
}

export interface HolidayPlan {
  steps: Step[];
  /** The people the plan is about (for "because" lines and the gift list). */
  for: HolidayPerson[];
}

/** How far ahead a holiday is worth planning. Christmas gifts need longer than Halloween candy. */
export const HOLIDAY_LEAD: Record<string, number> = {
  "Mother's Day": 14,
  "Father's Day": 14,
  "Valentine's Day": 14,
  "Christmas Day": 28,
  Halloween: 21,
  Thanksgiving: 21,
  "New Year's Eve": 14,
  "Easter Sunday": 10,
};

/** A plan for a holiday that involves the user's people, or null when it doesn't concern them. */
export function holidayPlan(name: string, daysAway: number, date: CivilDate, people: HolidayPerson[]): HolidayPlan | null {
  const lead = HOLIDAY_LEAD[name];
  if (lead == null) return null;
  const phase = phaseOf(daysAway, lead);
  if (!phase) return null;
  const rel = (r: (x: string) => boolean) => people.filter((p) => r(p.relation));
  const kids = rel(isKid);
  const partner = rel(isPartner)[0] ?? null;
  const steps: Step[] = [];
  const by = (n: number) => `By ${shortDay(addDays(date, -n))}`;

  switch (name) {
    case "Mother's Day":
    case "Father's Day": {
      const parentRel = name === "Mother's Day" ? "mother" : "father";
      const parent = rel((r) => r === parentRel)[0] ?? null;
      // The partner is the kids' mother or father. Relation words carry the hint (wife/husband); "partner" is assumed.
      const partnerFits = partner && kids.length && (partner.relation === "partner" || (parentRel === "mother" ? partner.relation === "wife" : partner.relation === "husband"));
      if (!parent && !partnerFits) return null;
      const who: HolidayPerson[] = [];
      if (parent) {
        who.push(parent);
        if (phase === "plan" || phase === "prep") {
          steps.push({ when: by(4), text: `Mail a card to ${parent.name}${parent.ideas.length ? ` and get ${parent.ideas[0]}` : ""}` });
          if (!parent.ideas.length && parent.profile.likes.length) steps.push({ when: by(4), text: `A small gift around what ${parent.name} likes: ${list(parent.profile.likes.slice(0, 2).map((l) => l.value))}` });
        }
        if (phase === "day") steps.push({ when: "This morning", text: `Call ${parent.name}${kids.length ? ` with ${list(kids.map((k) => k.name))}` : ""}` });
        if (phase === "eve") steps.push({ when: "Sunday", text: `Plan a moment to call ${parent.name}` });
      }
      if (partnerFits && partner) {
        who.push(partner);
        const kn = list(kids.map((k) => k.name));
        if (phase === "plan" || phase === "prep") steps.push({ when: "This weekend", text: `Help ${kn} make a card or a small gift for ${partner.name}` });
        if (phase === "eve") steps.push({ when: "Tonight", text: `Get breakfast things in for a surprise from ${kn}` });
        if (phase === "day") steps.push({ when: "This morning", text: `Breakfast in bed for ${partner.name}, served by ${kn}` });
      }
      return steps.length ? { steps, for: who } : null;
    }
    case "Valentine's Day": {
      if (!partner) return null;
      const p = partner.profile;
      if (phase === "plan") steps.push({ when: "Now", text: `Book a table${p.restaurant ? ` at ${p.restaurant.value}` : ""}: Valentine's evenings fill up early${kids.length ? ". Book a babysitter too" : ""}` });
      if (phase === "plan" || phase === "prep") steps.push({ when: by(2), text: `Order ${p.flowers?.value ?? "flowers"} and buy a card` });
      if (phase === "eve") steps.push({ when: "Tonight", text: `Write the card for ${partner.name}` });
      if (phase === "day") steps.push({ when: "This morning", text: `Give ${partner.name} the card${p.flowers ? ` and ${p.flowers.value}` : ""}` });
      return { steps, for: [partner] };
    }
    case "Christmas Day": {
      const giftees = people.filter((x) => circleOf(x.relation) === "household" || circleOf(x.relation) === "family");
      if (!giftees.length) return null;
      if (phase === "plan") {
        const withIdeas = giftees.filter((g) => g.ideas.length);
        const without = giftees.filter((g) => !g.ideas.length);
        if (withIdeas.length) steps.push({ when: by(10), text: `Order the gifts you saved: ${list(withIdeas.slice(0, 4).map((g) => `${g.ideas[0]} for ${g.name}`))}` });
        if (without.length) steps.push({ when: "This week", text: `Still no idea for ${list(without.slice(0, 5).map((g) => g.name))}. Tell me what they like and I'll keep it` });
        steps.push({ when: by(10), text: "Order anything that ships: delivery slows down in the last week" });
        if (giftees.some((g) => circleOf(g.relation) === "family")) steps.push({ when: by(7), text: "Mail cards to family who live far away" });
      } else if (phase === "prep") {
        steps.push({ when: "This week", text: "Buy the last gifts in person and wrap as you go" });
        steps.push({ when: "This week", text: "Plan the Christmas meal and order anything that needs ordering" });
      } else if (phase === "eve") {
        steps.push({ when: "Today", text: "Food shopping for the meal, and batteries for the toys" });
        if (kids.length) steps.push({ when: "Tonight", text: `Presents under the tree after ${list(kids.map((k) => k.name))} are asleep` });
      } else {
        const fam = giftees.filter((g) => circleOf(g.relation) === "family");
        if (fam.length) steps.push({ when: "Today", text: `Call ${list(fam.slice(0, 3).map((g) => g.name))}` });
        else return null;
      }
      return { steps, for: giftees };
    }
    case "Halloween": {
      if (!kids.length) return null;
      const kn = list(kids.map((k) => k.name));
      if (phase === "plan") steps.push({ when: "This week", text: `Sort out costumes with ${kn}` });
      if (phase === "prep") steps.push({ when: "This weekend", text: `Carve a pumpkin with ${kn}, and check the costumes fit` });
      if (phase === "eve") steps.push({ when: "Today", text: "Buy candy for trick-or-treaters" });
      if (phase === "day") steps.push({ when: "This evening", text: `Trick-or-treating with ${kn}: flashlight, a bag each, an eye on the candy` });
      return { steps, for: kids };
    }
    case "Thanksgiving": {
      if (phase === "plan") steps.push({ when: "This week", text: "Decide where you're having it and who's coming. Order the turkey if you're hosting" });
      if (phase === "prep") steps.push({ when: "This weekend", text: "Plan the menu and do the big shop; a frozen turkey needs about 4 days in the fridge to thaw" });
      if (phase === "eve") steps.push({ when: "Today", text: "Last shopping and anything you can cook ahead" });
      if (phase === "day") {
        const fam = people.filter((x) => circleOf(x.relation) === "family");
        if (!fam.length) return null;
        steps.push({ when: "Today", text: `Call ${list(fam.slice(0, 3).map((g) => g.name))} if you're apart` });
      }
      return { steps, for: [] };
    }
    case "New Year's Eve": {
      if (phase === "plan") steps.push({ when: "This week", text: `Settle the plans for the night${kids.length ? " and book a babysitter if you're going out" : ""}` });
      else if (phase === "eve" || phase === "day") steps.push({ when: phase === "day" ? "Today" : "Tomorrow", text: "Drinks and food for midnight; plan the ride home" });
      else return null;
      return { steps, for: [] };
    }
    case "Easter Sunday": {
      if (!kids.length) return null;
      if (phase === "plan" || phase === "prep") steps.push({ when: "This week", text: `Buy eggs to dye and chocolate for an egg hunt with ${list(kids.map((k) => k.name))}` });
      else if (phase === "eve") steps.push({ when: "Saturday night", text: "Hide the eggs" });
      else steps.push({ when: "This morning", text: `Egg hunt with ${list(kids.map((k) => k.name))}` });
      return { steps, for: kids };
    }
  }
  return null;
}

/** What day-to-day word to use for a phase in a title: "today", "tomorrow", "in 5 days". */
export function inDays(d: number): string {
  return d === 0 ? "is today" : d === 1 ? "is tomorrow" : `is in ${d} days`;
}

/**
 * Calendar events that look like someone's birthday or anniversary, matched to a person Muninn knows. Only the
 * person's id and the date come out: the event title is written by other people and never reaches a suggestion.
 */
export function calendarOccasions(
  events: { date: string; title: string }[],
  people: { id: string; name: string; relation: string }[],
): { date: string; person_id: string; key: "birthday" | "anniversary" }[] {
  const out: { date: string; person_id: string; key: "birthday" | "anniversary" }[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    const t = e.title.toLowerCase();
    const key = /birthday|b-?day|anniversaire|cumplea|geburtstag/.test(t) ? "birthday" : /anniversary/.test(t) ? "anniversary" : null;
    if (!key) continue;
    for (const p of people) {
      if (p.relation === "self" || p.name.length < 2) continue;
      const first = p.name.toLowerCase().split(/\s+/)[0];
      if (!new RegExp(`(^|[^\\p{L}])${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "u").test(t)) continue;
      const k = `${p.id}:${e.date}:${key}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ date: e.date, person_id: p.id, key });
    }
  }
  return out;
}

// Words a step may start with that read fine in lower case after "This morning:". Anything else (a name, "I") keeps
// its capital, so "Tonight: Emma's favourite..." is never turned into "emma's".
const LOWERABLE = new Set(
  "a an and ask block book breakfast bring buy call carve check collect confirm decide decorate dinner do drinks drop egg food get give help hide if last mail make one order pay pick plan presents send set settle sort spend still suggest test the trick wake wish write"
    .split(" "),
);

/** "This morning: wake Emma with candles..." */
export function stepLine(s: Step): string {
  const first = s.text.split(/\s/)[0].toLowerCase();
  const text = LOWERABLE.has(first) ? `${s.text[0].toLowerCase()}${s.text.slice(1)}` : s.text;
  return `${s.when}: ${text}`;
}
