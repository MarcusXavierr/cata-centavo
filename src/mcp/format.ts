export function toDecimal(cents: number): string {
  let sign: string;
  if (cents < 0) {
    sign = "-";
  } else {
    sign = "";
  }
  const absoluteCents = Math.abs(cents);
  const whole = Math.trunc(absoluteCents / 100);
  const fraction = absoluteCents % 100;

  return `${sign}${whole}.${fraction.toString().padStart(2, "0")}`;
}

/** Tenths of a percent as a one-decimal string: `125` → `"12.5"`, `-3` → `"-0.3"`. Mirrors `toDecimal`. */
export function toPercent(tenths: number): string {
  let sign: string;
  if (tenths < 0) {
    sign = "-";
  } else {
    sign = "";
  }
  const absoluteTenths = Math.abs(tenths);
  return `${sign}${Math.trunc(absoluteTenths / 10)}.${absoluteTenths % 10}`;
}

export function prune(value: unknown): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const pruned = prune(item);
      if (pruned === undefined) {
        return [];
      }
      return [pruned];
    });
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        const pruned = prune(item);
        if (pruned === undefined) {
          return [];
        }
        return [[key, pruned]];
      }),
    );
  }

  return value;
}
