// Test stand-in for drizzle-orm/vercel-postgres + @vercel/postgres.
// An in-memory "outage_history" table that enforces the same unique index as
// lib/database/schema.ts (district_id, feeder, start_time) and implements
// INSERT ... ON CONFLICT ... RETURNING like Postgres:
// - DO NOTHING skips conflicting rows (including later duplicates in the statement).
// - DO UPDATE applies lib/database/outage-history.ts's merge (newest non-blank
//   restoration_time / reason wins), returns only rows it changed, and rejects
//   a statement that would touch the same row twice, as Postgres does.
export const sql = {};

export function drizzle() {
  const tables = new Map(); // tableName -> Map(uniqueKey -> row)
  let nextId = 1;
  const keyOf = (v) => `${v.districtId}|${v.feeder}|${v.startTime}`;

  function run(table, values, onConflict) {
    return {
      async returning() {
        await Promise.resolve();
        if (db.failAll) throw new Error('simulated Postgres outage');
        const t = tables.get(table.__table) ?? new Map();
        tables.set(table.__table, t);
        const out = [];
        const touched = new Set();
        for (const v of values) {
          const key = keyOf(v);
          const existing = t.get(key);
          if (!existing) {
            const row = { id: nextId++, ...v };
            t.set(key, row);
            touched.add(key);
            out.push({ id: row.id, insertedId: row.id });
            continue;
          }
          if (onConflict === 'nothing') continue;
          if (touched.has(key)) {
            throw new Error('ON CONFLICT DO UPDATE command cannot affect row a second time');
          }
          touched.add(key);
          const restorationTime = v.restorationTime || existing.restorationTime;
          const reason = v.reason || existing.reason;
          if (restorationTime === existing.restorationTime && reason === existing.reason) continue; // setWhere false
          Object.assign(existing, { restorationTime, reason });
          out.push({ id: existing.id, insertedId: existing.id });
        }
        return out;
      },
    };
  }

  const db = {
    failAll: false, // set true to make every INSERT reject (Postgres unreachable)
    rows(tableName) {
      return [...(tables.get(tableName)?.values() ?? [])];
    },
    insert(table) {
      return {
        values(values) {
          return {
            onConflictDoNothing: () => run(table, values, 'nothing'),
            onConflictDoUpdate: () => run(table, values, 'update'),
          };
        },
      };
    },
  };
  globalThis.__fakeDb = db;
  return db;
}
