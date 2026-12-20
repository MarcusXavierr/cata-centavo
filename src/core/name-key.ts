/**
 * The form two user-chosen names are compared in: accents and case set aside,
 * whitespace collapsed, so "Délivery " and "delivery" are one name. Spending
 * groups and named cards both refuse a second name with the same key.
 */
export function nameKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}
