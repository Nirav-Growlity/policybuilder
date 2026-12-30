import { coverAssetIdFromReference } from "./cover-composition";
import type { CoverComposition, CoverLibraryItem, CoverOrigin, Policy } from "./types";

/**
 * The AI cover library belongs to the organization and holds what the AI made.
 * What a user changes on such a cover belongs to the policy: the cover in use is
 * `aiCoverComposition`, and the edited covers it took the place of wait in
 * `editedAICovers`. Each remembers the library's cover it was made from, because
 * its picture may be replaced and several covers can share one picture.
 */

/** `generated` says who made the cover, `brand` what to do when the logo changes, `madeFrom` where it came from and `titled` which title it was laid out for, not how it looks. */
export const looksOf = (composition: CoverComposition): string => JSON.stringify({ ...composition, generated: undefined, brand: undefined, madeFrom: undefined, titled: undefined });

/** The same cover, whether or not the user has been in the editor with it. */
export function coverCompositionsEqual(left: CoverComposition | undefined, right: CoverComposition | undefined): boolean {
  return Boolean(left && right && looksOf(left) === looksOf(right));
}

/** Whether this is still exactly what the AI made: its mark says so, or it is from before covers could be edited. */
export function isUntouchedAICover(composition: CoverComposition): boolean {
  return composition.sourceTemplateId === "ai-generated" && (!composition.authored || composition.generated === true);
}

const marks = new WeakMap<CoverComposition, string>();

/** A short mark of how a cover looks. */
function lookMark(composition: CoverComposition): string {
  const known = marks.get(composition);
  if (known) return known;
  const looks = looksOf(composition);
  const mark = [2166136261, 3421674724].map((seed) => {
    let hash = seed;
    for (let index = 0; index < looks.length; index += 1) hash = Math.imul(hash ^ looks.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(36).padStart(7, "0");
  }).join("");
  marks.set(composition, mark);
  return mark;
}

function originOf(composition: CoverComposition, look: string): CoverOrigin {
  const picture = coverAssetIdFromReference(composition.background.assetId);
  return { look, ...(picture && !picture.startsWith("data:") ? { picture } : {}) };
}

/**
 * Which cover this one was made from: itself, until the user edits it. One that
 * was edited before covers remembered this has only its picture to go by, and a
 * mark no cover in the library has.
 */
export function coverOrigin(composition: CoverComposition): CoverOrigin {
  return composition.madeFrom ?? originOf(composition, `${isEditedAICover(composition) ? "x" : ""}${lookMark(composition)}`);
}

/** Whether the user changed this cover, so that the library cannot give it back. */
export function isEditedAICover(composition: CoverComposition): boolean {
  return composition.authored === true && !composition.generated && composition.madeFrom?.look !== lookMark(composition);
}

type AICovers = Pick<Policy, "aiCoverComposition" | "editedAICovers">;
const sameOrigin = (left: CoverComposition, right: CoverComposition) => coverOrigin(left).look === coverOrigin(right).look;

/**
 * The change that puts another AI cover in the policy. Everything that replaces
 * the AI cover goes through here: an edited one is put away first, unless `next`
 * is a later state of that same cover.
 */
export function withAICover({ aiCoverComposition: current, editedAICovers = [] }: AICovers, next: CoverComposition): AICovers {
  const others = editedAICovers.filter((kept) => !sameOrigin(kept, next));
  const away = current && isEditedAICover(current) && !sameOrigin(current, next) ? [{ ...current, madeFrom: coverOrigin(current) }, ...others.filter((kept) => !sameOrigin(kept, current))] : others;
  return { aiCoverComposition: next, ...(away.length === editedAICovers.length && away.every((kept, index) => kept === editedAICovers[index]) ? {} : { editedAICovers: away }) };
}

type OwnCovers = AICovers & Pick<Policy, "madeAICovers">;

export const coverPictures = (...covers: (CoverComposition | undefined)[]): string[] => [...new Set(covers.flatMap((cover) => (cover && coverOrigin(cover).picture) || []))];

/** The pictures of the covers made for this policy. A policy from before this was written down has the ones it holds. */
export function ownCoverPictures({ madeAICovers, aiCoverComposition, editedAICovers = [] }: OwnCovers): string[] {
  return madeAICovers ?? coverPictures(aiCoverComposition, ...editedAICovers);
}

/** The change that writes down that covers with these pictures were made for the policy. None when it has them all. */
export function madeCoversChange(policy: OwnCovers, pictures: readonly string[]): Pick<Policy, "madeAICovers"> | undefined {
  const own = ownCoverPictures(policy);
  const added = pictures.filter((picture) => !own.includes(picture));
  return added.length ? { madeAICovers: [...added, ...own] } : undefined;
}

/**
 * `change`, and with it what was the policy's own, where that is not written down yet and the change would lose track of
 * it. A card must not move to the other group because another one was picked.
 */
export function keepingOwnCovers<T extends Partial<Policy>>(policy: OwnCovers, change: T): T {
  if (policy.madeAICovers) return change;
  const own = ownCoverPictures(policy);
  const after = ownCoverPictures({ ...policy, ...change });
  return own.length === after.length && own.every((picture) => after.includes(picture)) ? change : { ...change, madeAICovers: own };
}

/** The library's cover that a cover of the policy was made from. */
export function libraryItemOf(items: readonly CoverLibraryItem[], composition: CoverComposition | undefined): CoverLibraryItem | undefined {
  if (!composition) return undefined;
  const { look, picture } = coverOrigin(composition);
  return items.find((item) => lookMark(item.composition) === look)
    ?? (composition.madeFrom ? undefined : items.find((item) => coverCompositionsEqual(item.composition, composition)))
    // Covers edited before they remembered where they came from. A cover saved from the editor is no original of its picture.
    ?? (picture ? items.find((item) => isUntouchedAICover(item.composition) && coverAssetIdFromReference(item.composition.background.assetId) === picture) : undefined);
}

export type AICoverCard = {
  id: string;
  /** The library's own cover. Without one, only this policy still has the cover. */
  item?: CoverLibraryItem;
  /** The user's version when there is one. */
  composition: CoverComposition;
  edited: boolean;
  /** This is the policy's AI cover now. */
  current: boolean;
};

/** One card for each cover in the library, with the user's version of it, and one for each edited cover that has none there. */
export function aiCoverCards(items: readonly CoverLibraryItem[], { aiCoverComposition, editedAICovers = [] }: AICovers): AICoverCard[] {
  const cards: AICoverCard[] = items.map((item) => ({ id: item.id, item, composition: item.composition, edited: false, current: false }));
  const taken = new Set<string>();
  const own: AICoverCard[] = [];
  for (const composition of aiCoverComposition ? [aiCoverComposition, ...editedAICovers] : editedAICovers) {
    const current = composition === aiCoverComposition;
    const edited = isEditedAICover(composition);
    const item = libraryItemOf(items, composition);
    const card = item && !taken.has(item.id) ? cards.find(({ id }) => id === item.id) : undefined;
    if (card) {
      taken.add(card.id);
      Object.assign(card, { composition, current, edited: edited && !coverCompositionsEqual(composition, card.item?.composition) });
    } else if (edited) own.push({ id: `own-${coverOrigin(composition).look}`, composition, edited, current });
  }
  return [...own, ...cards];
}

/** The cards of the covers made for this policy, and the others. A cover that only this policy has is its own. */
export function splitCoverCards(cards: readonly AICoverCard[], pictures: readonly string[]): { own: AICoverCard[]; others: AICoverCard[] } {
  const isOwn = ({ item }: AICoverCard) => !item || coverPictures(item.composition).some((picture) => pictures.includes(picture));
  return { own: cards.filter(isOwn), others: cards.filter((card) => !isOwn(card)) };
}

/** The cover to use or edit from a card. */
export const cardCover = ({ composition, edited }: AICoverCard): CoverComposition => edited ? composition : withCardOrigin(composition);

/** The change that puts a card's cover in the policy: the user's version, or a fresh copy of the library's. */
export const cardChange = (policy: AICovers, card: AICoverCard): AICovers => card.current ? {} : withAICover(policy, cardCover(card));

/**
 * The change that forgets the user's version of a card. The library's cover is
 * back in its place. The card is looked up as it is now: the question may have
 * been asked about an earlier state of the policy.
 */
export function originalCardChange(policy: AICovers, items: readonly CoverLibraryItem[], id: string): AICovers {
  const card = aiCoverCards(items, policy).find((candidate) => candidate.id === id);
  if (!card?.edited) return {};
  if (card.current) return { aiCoverComposition: card.item && withCardOrigin(card.item.composition) };
  return { editedAICovers: policy.editedAICovers?.filter((kept) => kept !== card.composition) };
}

/** The change that takes a deleted cover out of the policy too, or it would come back as a card of its own. `items` still has it. */
export function deletedCardChange(policy: AICovers, items: readonly CoverLibraryItem[], id: string): Partial<Policy> {
  const card = aiCoverCards(items, policy).find((candidate) => candidate.id === id);
  return card?.current ? { aiCoverComposition: undefined, coverChosen: true } : originalCardChange(policy, items, id);
}

/** A cover saved from the editor looks edited by itself, so it is marked as the original it is here. */
function withCardOrigin(composition: CoverComposition): CoverComposition {
  return isUntouchedAICover(composition) ? composition : { ...composition, madeFrom: originOf(composition, lookMark(composition)) };
}
