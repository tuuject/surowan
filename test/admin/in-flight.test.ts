import { expect, test } from 'vitest';
import { InFlightWork } from '../../src/ingress/admin/in-flight.ts';

test('stopping aborts the signal and waits for the work already started', async () => {
  const inFlight = new InFlightWork();
  const work = Promise.withResolvers<string>();
  const handed = inFlight.track(work.promise);
  let stopped = false;
  const stopping = inFlight.stop().then(() => {
    stopped = true;
  });

  expect(inFlight.signal.aborted).toBe(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(stopped).toBe(false);

  work.resolve('answer');
  await stopping;
  await expect(handed).resolves.toBe('answer');
});

test('failed work reaches its caller and does not fail the stop', async () => {
  const inFlight = new InFlightWork();
  const work = Promise.withResolvers<never>();
  const handed = inFlight.track(work.promise);
  const stopping = inFlight.stop();
  work.reject(new Error('provider is down'));

  await expect(handed).rejects.toThrow('provider is down');
  await expect(stopping).resolves.toBeUndefined();
});

test('the host shutting down aborts the signal without a stop', () => {
  const host = new AbortController();
  const inFlight = new InFlightWork(host.signal);
  expect(inFlight.signal.aborted).toBe(false);
  host.abort();
  expect(inFlight.signal.aborted).toBe(true);
});
