import { expect, test } from 'vitest';
import { runDependency } from '../../src/doctor/dependencies.ts';

test('a labelled dependency failure includes only the bounded stderr tail', async () => {
  const failure = await runDependency(
    [
      process.execPath,
      '-e',
      "process.stderr.write('discarded-prefix\\n' + 'x'.repeat(5000) + '\\nlast-detail'); process.exitCode = 1;",
    ],
    { failureLabel: 'Lottie renderer', captureStderr: true },
  ).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  const message = (failure as Error).message;
  expect(message).toContain('Lottie renderer probe failed with exit code 1:');
  expect(message).toContain('last-detail');
  expect(message).not.toContain('discarded-prefix');
  expect(message).not.toContain(process.execPath);
  expect(message.length).toBeLessThan(4300);
});
