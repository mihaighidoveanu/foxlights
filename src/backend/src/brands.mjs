import { randomBytes } from "node:crypto";

/**
 * Brands the organizer invited to design showpieces. Each gets a private link
 * (/brand?key=...) with no account or password: whoever has the link designs
 * for that brand, and the organizer approves every pattern before the crowd
 * can see it. Removing a brand makes its link stop working.
 */

export class BrandError extends Error {}

const MAX = 50;

export function createBrands({ makeKey = () => randomBytes(18).toString("base64url") } = {}) {
  let list = [];
  let count = 0;
  const copy = (b) => ({ ...b });

  return {
    list: () => list.map(copy),
    add(input) {
      const name = typeof input?.name === "string" ? input.name.trim() : "";
      if (!name || name.length > 32) throw new BrandError("Give the brand a name of at most 32 characters.");
      if (list.length >= MAX) throw new BrandError(`At most ${MAX} brands.`);
      let id;
      do id = `brand-${++count}`; while (list.some((b) => b.id === id));
      const brand = { id, name, key: makeKey() };
      list = [...list, brand];
      return copy(brand);
    },
    byKey(key) {
      if (typeof key !== "string" || !key) return null;
      const b = list.find((x) => x.key === key);
      return b ? copy(b) : null;
    },
    remove(id) {
      if (!list.some((b) => b.id === id)) throw new BrandError("No brand with that id.");
      list = list.filter((b) => b.id !== id);
    },
  };
}
