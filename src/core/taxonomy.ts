import { isCategoryId, type CategoryId } from "./category.ts";
import { TAXONOMY, type TaxonomyEntry, type TaxonomyId } from "./taxonomy-tree.ts";

export type { TaxonomyEntry, TaxonomyId };

/**
 * What the roll-up needs from an entry, and all `GET /categories` is parsed
 * into: the labels play no part in it.
 */
export type RollupEntry = Pick<TaxonomyEntry, "id" | "parentId" | "parentDescription">;


function parentOf(id: string, parents: ReadonlyMap<string, string | null>): string | null {
  if (!parents.has(id)) {
    throw new Error(`Category points to missing parent ${id}`);
  }

  const parentId = parents.get(id);
  if (parentId === undefined) {
    throw new Error(`Category points to missing parent ${id}`);
  }

  return parentId;
}

function rootOf(id: string, parents: ReadonlyMap<string, string | null>): CategoryId {
  const seen = new Set<string>();
  let current = id;

  while (true) {
    if (seen.has(current)) {
      throw new Error(`Category tree contains a cycle at ${current}`);
    }
    seen.add(current);

    const parentId = parentOf(current, parents);
    if (parentId === undefined) {
      throw new Error(`Category ${id} points to missing parent ${current}`);
    }

    if (parentId === null) {
      if (!isCategoryId(current)) {
        throw new Error(`Category tree root ${current} is not a top-level category`);
      }
      return current;
    }

    current = parentId;
  }
}

/** Maps every category id to its top-level ancestor, transitively. */
export function buildRollup(entries: readonly RollupEntry[]): ReadonlyMap<string, CategoryId> {
  const parents = new Map<string, string | null>();

  for (const entry of entries) {
    if (parents.has(entry.id)) {
      throw new Error(`Category tree contains duplicate id ${entry.id}`);
    }
    parents.set(entry.id, entry.parentId);
  }

  const rollup = new Map<string, CategoryId>();
  for (const entry of entries) {
    rollup.set(entry.id, rootOf(entry.id, parents));
  }

  return rollup;
}

/**
 * Built once at module load. `buildRollup` throws on a duplicate id, a missing
 * parent, a cycle or a root that is not top-level — so a defect in the shipped
 * constant fails the suite rather than a user's walk.
 */
const ROLLUP = buildRollup(TAXONOMY);

/**
 * The top-level ancestor of a Pluggy category id, or `null` when we do not know
 * the id.
 *
 * Returning `null` rather than throwing is the whole point: the tree ships as
 * code, so a category Pluggy adds tomorrow is absent by construction. An
 * unknown leaf must cost that one row its group, not take a whole account's
 * walk down with it (design D3).
 */
export function topCategoryOf(categoryId: string | null): CategoryId | null {
  if (categoryId === null) {
    return null;
  }
  return ROLLUP.get(categoryId) ?? null;
}


type ShippedEntry = (typeof TAXONOMY)[number];

/** Every tree entry by id, built once. A Map, so `"constructor"` is not an id. */
const ENTRIES: ReadonlyMap<string, ShippedEntry> = new Map(TAXONOMY.map((entry) => [entry.id, entry]));

/**
 * The guard for any category id an agent sends: one of the 22 groups or any of
 * the 108 ids below them.
 */
export function isTaxonomyId(value: string): value is TaxonomyId {
  return ENTRIES.has(value);
}

function entryOf(id: TaxonomyId): ShippedEntry {
  const entry = ENTRIES.get(id);
  // Stryker disable all: unreachable through the types, since a `TaxonomyId` is a tree id; it guards a value cast past the compiler.
  if (entry === undefined) {
    throw new Error(`Unknown category id ${id}`);
  }
  // Stryker restore all
  return entry;
}

/** The two labels of a tree id, Portuguese for the user and English for the agent. */
export function taxonomyLabel(id: TaxonomyId): { readonly pt: string; readonly en: string } {
  const entry = entryOf(id);
  return { pt: entry.pt, en: entry.en };
}

/**
 * The id itself followed by every ancestor up to its group, built from
 * `parentId`. This is the closure the `cache.db` seed writes, so a filter on
 * an id matches that id and everything below it.
 */
export function ancestorsOf(id: TaxonomyId): readonly TaxonomyId[] {
  const chain: TaxonomyId[] = [];
  let current: ShippedEntry | undefined = entryOf(id);
  while (current !== undefined) {
    chain.push(current.id);
    current = ENTRIES.get(current.parentId ?? "");
  }
  return chain;
}

const CHILDREN: ReadonlyMap<string, readonly TaxonomyId[]> = groupChildren();

function groupChildren(): ReadonlyMap<string, readonly TaxonomyId[]> {
  const children = new Map<string, TaxonomyId[]>();
  for (const entry of TAXONOMY) {
    if (entry.parentId !== null) {
      children.set(entry.parentId, [...(children.get(entry.parentId) ?? []), entry.id]);
    }
  }
  return children;
}

/** The ids directly below one, in the tree's order; none for a leaf. */
export function childrenOf(id: TaxonomyId): readonly TaxonomyId[] {
  return CHILDREN.get(id) ?? [];
}

/**
 * What a read tool's `categories` filter accepts: any id in the tree, a group
 * or anything below one, or `"none"` for the rows the derivation could not
 * categorize.
 *
 * `"none"` exists because after the enrichment stops, "show me what has no
 * category so I can fix it" is the workflow, and the aggregate's null group
 * samples ten ids rather than listing them (design D6).
 */
export function isCategoryFilterValue(value: string): value is TaxonomyId | "none" {
  return value === "none" || isTaxonomyId(value);
}
