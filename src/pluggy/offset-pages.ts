import type { z } from "zod";

import { ResponseShapeError } from "./errors.ts";

/** One authenticated, validated GET, failing with `describe` in the message. */
export type Getter = <T>(path: string, schema: z.ZodType<T>, describe: string) => Promise<T>;

/** Pluggy's offset envelope: `page` of `totalPages`, `total` rows in all. */
export type OffsetPage<Row> = {
  readonly total: number;
  readonly totalPages: number;
  readonly page: number;
  readonly results: readonly Row[];
};

const PAGE_SIZE = 500;

/**
 * Every row of an offset-paged endpoint, walked to the reported `totalPages`.
 * Page 1 comes first, then pages 2..N in parallel. Pages that disagree about
 * their own metadata, or repeat an id, fail as a `ResponseShapeError`: a
 * shifted page would otherwise drop or double money silently.
 *
 * `path` may carry a base query (`/loans?itemId=…`) or none
 * (`/investments/{id}/transactions`); the walker appends `pageSize` and `page`
 * after the right separator.
 */
export async function walkOffsetPages<Row extends { readonly id: string }>(
  get: Getter,
  path: string,
  schema: z.ZodType<OffsetPage<Row>>,
  describe: string,
): Promise<readonly Row[]> {
  let separator = "?";
  if (path.includes("?")) {
    separator = "&";
  }
  const pageAt = (page: number) => get(`${path}${separator}pageSize=${PAGE_SIZE}&page=${page}`, schema, describe);

  const firstPage = await pageAt(1);
  validateFirstPage(firstPage, describe);
  const following = await Promise.all(Array.from({ length: firstPage.totalPages - 1 }, (_, index) => pageAt(index + 2)));
  validateFollowingPages(firstPage, following, describe);

  return uniqueRows([firstPage, ...following], describe);
}

function validateFirstPage(page: OffsetPage<unknown>, describe: string): void {
  if (page.page !== 1) {
    throw new ResponseShapeError(`${describe}: page 1 reported page ${page.page}`);
  }
  if (!Number.isSafeInteger(page.total) || page.total < 0) {
    throw new ResponseShapeError(`${describe}: page 1 has an invalid total`);
  }
  if (!Number.isSafeInteger(page.totalPages) || page.totalPages < 1) {
    throw new ResponseShapeError(`${describe}: page 1 has an invalid totalPages`);
  }
}

function validateFollowingPages(
  firstPage: OffsetPage<unknown>,
  pages: readonly OffsetPage<unknown>[],
  describe: string,
): void {
  for (const [index, page] of pages.entries()) {
    const requestedPage = index + 2;
    if (page.page !== requestedPage) {
      throw new ResponseShapeError(`${describe}: page ${requestedPage} reported page ${page.page}`);
    }
    if (page.total !== firstPage.total) {
      throw new ResponseShapeError(`${describe}: page ${requestedPage} changed total`);
    }
    if (page.totalPages !== firstPage.totalPages) {
      throw new ResponseShapeError(`${describe}: page ${requestedPage} changed totalPages`);
    }
  }
}

function uniqueRows<Row extends { readonly id: string }>(pages: readonly OffsetPage<Row>[], describe: string): readonly Row[] {
  const seenIds = new Set<string>();
  const rows: Row[] = [];
  for (const page of pages) {
    for (const row of page.results) {
      if (seenIds.has(row.id)) {
        throw new ResponseShapeError(`${describe}: id ${row.id} was already seen`);
      }
      seenIds.add(row.id);
      rows.push(row);
    }
  }
  return rows;
}
