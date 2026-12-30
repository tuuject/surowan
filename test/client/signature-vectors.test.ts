/**
 * The signature vectors both implementations read.
 *
 * The file under `client/testdata/` is produced by the TypeScript implementation
 * (`scripts/client-signature-vectors.ts`), which is the one the server verifies
 * with, so this test pins it: a change to the signing module, or to the vectors,
 * fails here until the file is regenerated. The Go client reads the same file
 * (`client/internal/api/signing_test.go`), which is what keeps the two sides from
 * drifting into signatures the server rejects.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  buildSignatureVectors,
  renderSignatureVectors,
  SIGNATURE_VECTORS_PATH,
} from '../../scripts/client-signature-vectors.ts';
import { REPO_ROOT } from '../conventions/shared.ts';

test('the checked-in vectors are exactly what the TypeScript implementation produces', () => {
  const onDisk = readFileSync(resolve(REPO_ROOT, SIGNATURE_VECTORS_PATH), 'utf8');
  expect(onDisk, 'run `node scripts/client-signature-vectors.ts`').toBe(renderSignatureVectors());
});

test('the vectors cover every primitive the Go client rebuilds', () => {
  const vectors = buildSignatureVectors();
  expect(vectors.canonicalSignature.length).toBeGreaterThan(0);
  expect(vectors.pairingProof.length).toBeGreaterThan(0);
  expect(vectors.signing.messages.length).toBeGreaterThan(0);
  for (const entry of vectors.canonicalSignature) {
    expect(entry.canonical).toContain('SUROWAN-SIGNATURE-V1\n');
    expect(entry.authorization).toMatch(
      /^Surowan-Signature v=1,client=\d+,ts=\d+,nonce=[A-Za-z0-9_-]+,sig=[A-Za-z0-9_-]{86}$/,
    );
    expect(entry.signature).toHaveLength(86);
  }
  for (const entry of vectors.pairingProof) {
    expect(entry.canonical).toContain('SUROWAN-PAIRING-CLAIM-V1\n');
  }
  // A 64-bit id is a string on the wire, and the vector keeps every digit.
  expect(vectors.canonicalSignature.some((entry) => entry.material.clientId === '9007199254740993')).toBe(true);
});
