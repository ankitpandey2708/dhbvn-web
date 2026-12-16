// Test stand-in for next/server: just enough of NextResponse for lib/dhbvn-route.ts.
export class NextResponse extends Response {
  static json(body, init) {
    return new Response(JSON.stringify(body), {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  }
  static redirect(url, init) {
    return new Response(null, { status: init?.status ?? 307, headers: { Location: String(url), ...(init?.headers ?? {}) } });
  }
}
