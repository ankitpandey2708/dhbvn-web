// Test stand-in for drizzle-orm's `sql` tag. The fake db in
// drizzle-vercel-postgres.mjs does not interpret SQL; it implements the
// statement's semantics directly.
export const sql = Object.assign((strings, ...values) => ({ strings, values }), {
  raw: (text) => ({ raw: text }),
});
