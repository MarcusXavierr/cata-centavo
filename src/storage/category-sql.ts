import { BRANCHES, IDENTITY_CATEGORY } from "../core/category-source.ts";

/**
 * The seven branches, each with its group and its leaf, plus the durable leaf.
 *
 * `c_<branch>` is the group that branch would give the row, one of the 22, and
 * the first non-null one decides the category. `l_<branch>` is the finest id
 * the same branch knows, or NULL when it only knows the group, and the winning
 * branch's leaf is the subcategory. Taking both from one branch is what keeps a
 * row corrected to Transportation from still saying "Food delivery" (ADR-0011).
 * A correction can be stored at any depth, so its group comes from
 * `category_rollup`; a correction stored as a group maps to itself.
 *
 * `c_leaf` is the finest category Pluggy still tells us about the row: what it
 * sends today, or what the snapshot remembers once it stops. It is provenance
 * for `getTransactionDetails` and never competes for the derived category.
 *
 * Resolution happens in `core/category-source.ts`, driven by the same array
 * that builds this.
 *
 * There is deliberately no `CREATE VIEW`. A view living in the droppable file
 * and referencing `userdata.` would couple `cache.db`'s schema to a schema name
 * that has to be attached already — including during the migration run at
 * startup, before any attach has happened.
 */
export const DERIVED_COLUMNS = `
  (SELECT r.top_id FROM userdata.category_overrides o JOIN category_rollup r ON r.id = o.category
     WHERE o.transaction_id = t.id)                                AS c_override,
  (SELECT o.category FROM userdata.category_overrides o
     WHERE o.transaction_id = t.id)                                AS l_override,
  (SELECT r.top_id FROM userdata.counterparty_categories c JOIN category_rollup r ON r.id = c.category
     WHERE t.document IS NOT NULL AND c.document = t.document AND c.origin = 'manual')        AS c_counterparty,
  (SELECT c.category FROM userdata.counterparty_categories c
     WHERE t.document IS NOT NULL AND c.document = t.document AND c.origin = 'manual')        AS l_counterparty,
  (SELECT '${IDENTITY_CATEGORY}' FROM userdata.owner_documents d
     WHERE t.document IS NOT NULL AND d.document = t.document LIMIT 1)                       AS c_identity,
  NULL                                                             AS l_identity,
  t.top_category_id                                                AS c_pluggy,
  t.category_id                                                    AS l_pluggy,
  (SELECT s.top_category_id FROM userdata.category_snapshot s
     WHERE s.transaction_id = t.id)                                AS c_snapshot,
  (SELECT s.category_id FROM userdata.category_snapshot s
     WHERE s.transaction_id = t.id)                                AS l_snapshot,
  (SELECT c.category FROM userdata.counterparty_categories c
     WHERE t.document IS NOT NULL AND c.document = t.document AND c.origin = 'learned')       AS c_learned,
  NULL                                                             AS l_learned,
  (SELECT m.category FROM mcc_categories m WHERE m.mcc = t.mcc)    AS c_mcc,
  (SELECT m.subcategory FROM mcc_categories m WHERE m.mcc = t.mcc) AS l_mcc,
  COALESCE(t.category_id, (SELECT s.category_id FROM userdata.category_snapshot s
     WHERE s.transaction_id = t.id))                               AS c_leaf
`;

export const DERIVED_CATEGORY = `COALESCE(${BRANCHES.map((branch) => `c_${branch}`).join(", ")})`;

/**
 * The leaf of the branch that won. The winner is still decided by the first
 * non-null group, so a Pluggy id the tree does not know falls through to the
 * next branch exactly as it does for the category.
 */
export const DERIVED_LEAF = `CASE ${BRANCHES.map((branch) => `WHEN c_${branch} IS NOT NULL THEN l_${branch}`).join(" ")} END`;
