// Test stand-in for drizzle-orm/pg-core. Builds plain column descriptors
// ({ column: 'snake_name' }) so lib/database/schema.ts can be imported unchanged.
const column = (name) => {
  const col = { column: name };
  const chain = new Proxy(col, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => chain; // .notNull() .primaryKey() .default() .unique() .defaultNow() ...
    },
  });
  return chain;
};
const index = (name) => ({ on: (...cols) => ({ index: name, cols }) });

export const pgTable = (name, cols, extra) => ({ __table: name, ...cols, __extra: extra });
export const serial = column;
export const integer = column;
export const varchar = column;
export const text = column;
export const timestamp = column;
export const boolean = column;
export const bigint = column;
export const jsonb = column;
export const uniqueIndex = index;
export { index };
