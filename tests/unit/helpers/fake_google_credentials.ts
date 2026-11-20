import { generateKeyPairSync } from 'node:crypto';

/**
 * Builds a Base64 encoded service account JSON that the Firebase Admin and
 * Google Analytics SDKs accept at construction time. No network calls are
 * made with it; the private key is a throwaway generated per run.
 */
export function fakeServiceAccountBase64(): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const account = {
    type: 'service_account',
    project_id: 'kit-test-project',
    private_key_id: 'test-key-id',
    private_key: privateKey,
    client_email: 'kit-test@kit-test-project.iam.gserviceaccount.com',
    client_id: '1234567890',
  };

  return Buffer.from(JSON.stringify(account)).toString('base64');
}
