import { describe, expect, it } from 'vitest';
import { createSubmitGate } from './submit-gate.ts';

describe('createSubmitGate', () => {
  it('drops the second click of a double click while the request is still running', () => {
    const gate = createSubmitGate();
    expect(gate.enter(100)).toBe(true);
    expect(gate.enter(100)).toBe(false);
  });

  it('drops the second click even when the server answered in between', () => {
    const gate = createSubmitGate();
    expect(gate.enter(100)).toBe(true);
    gate.settle(true);
    expect(gate.enter(300)).toBe(false);
  });

  it('counts a held key as one submission however long it is held', () => {
    const gate = createSubmitGate();
    expect(gate.enter(0)).toBe(true);
    gate.settle(true);
    const repeats = Array.from({ length: 100 }, (_, index) => gate.enter((index + 1) * 40));
    expect(repeats).not.toContain(true);
  });

  it('lets a deliberate second run through', () => {
    const gate = createSubmitGate();
    expect(gate.enter(0)).toBe(true);
    gate.settle(true);
    expect(gate.enter(1_000)).toBe(true);
  });

  it('never submits again while a slow request is running', () => {
    const gate = createSubmitGate();
    expect(gate.enter(0)).toBe(true);
    expect(gate.enter(30_000)).toBe(false);
  });

  it('lets a retry through right after a failure', () => {
    const gate = createSubmitGate();
    expect(gate.enter(0)).toBe(true);
    gate.settle(false);
    expect(gate.enter(200)).toBe(true);
  });
});
