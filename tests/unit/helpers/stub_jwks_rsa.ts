import { createRequire } from 'node:module';

/**
 * firebase-admin 14 -> jwks-rsa 4 loads `jose` (ESM only) through `require()`.
 * The Playwright test loader cannot do that ("request './jwe/compact/decrypt.js'
 * is not in cache"), although plain Node and Adonis can. jwks-rsa is only used to
 * verify ID tokens, which these tests never do, so pre-seed the require cache with
 * a stub. Import this before anything that pulls in `firebase-admin/auth`.
 */
const nodeRequire = createRequire(import.meta.url);
const firebaseRequire = createRequire(nodeRequire.resolve('firebase-admin/app'));
const jwksPath = firebaseRequire.resolve('jwks-rsa');

nodeRequire.cache[jwksPath] = {
  id: jwksPath,
  filename: jwksPath,
  loaded: true,
  exports: { JwksClient: class {}, default: class {} },
} as unknown as NodeJS.Module;

export {};
