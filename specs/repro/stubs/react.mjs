// Minimal single-component hook runtime standing in for React, so the real
// lib/use-keyed-state.ts can run under node:test. Supports useState with
// functional updates; a `render(fn)` helper re-runs the component function the
// way React does after each state update (hooks matched by call order).
// State lives on globalThis because this file may be instantiated twice (once via
// the test's import(), once via the repo module's CJS require()).
const rt = (globalThis.__reactStub ??= { slots: [], cursor: 0 });

export function useState(initial) {
  const i = rt.cursor++;
  if (!(i in rt.slots)) rt.slots[i] = typeof initial === 'function' ? initial() : initial;
  const set = (next) => {
    rt.slots[i] = typeof next === 'function' ? next(rt.slots[i]) : next;
  };
  return [rt.slots[i], set];
}

/** Test helper (not part of React): run one render of `component(props)`. */
export function render(component, props) {
  rt.cursor = 0;
  return component(props);
}

export default { useState };
