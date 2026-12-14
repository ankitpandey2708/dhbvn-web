import { NextResponse } from 'next/server';

/** A `text/markdown` response with an `x-markdown-tokens` estimate (~4 chars/token). */
export function markdownResponse(md: string, status: number, extra: Record<string, string> = {}) {
  return new NextResponse(md, {
    status,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'x-markdown-tokens': String(Math.ceil(md.length / 4)),
      ...extra,
    },
  });
}
