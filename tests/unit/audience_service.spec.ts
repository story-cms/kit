import './helpers/stub_jwks_rsa';
import { test, expect } from '@playwright/test';
import { deleteApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

import { AudienceService } from '../../src/backend/services/audience_service';
import { fakeServiceAccountBase64 } from './helpers/fake_google_credentials';

/**
 * Characterization tests for the Audience feature. They exercise the real
 * firebase-admin SDK for initialisation (`getApps`, `initializeApp`, `cert`,
 * `getAuth`) and stub only the network call (`listUsers`), so they flag breakage
 * from a firebase-admin or uuid upgrade.
 */

type FakeUser = {
  uid: string;
  displayName?: string;
  email?: string;
  photoURL?: string;
  metadata: { creationTime?: string; lastSignInTime?: string };
};

const user = (uid: string, lastSignIn: string, extra: Partial<FakeUser> = {}): FakeUser => ({
  uid,
  displayName: `Name ${uid}`,
  email: `${uid}@example.com`,
  metadata: {
    creationTime: 'Mon, 01 Jan 2024 10:00:00 GMT',
    lastSignInTime: lastSignIn,
  },
  ...extra,
});

function serviceWith(
  listUsers: (max: number, token?: string) => Promise<{ users: FakeUser[]; pageToken?: string }>,
): AudienceService {
  const service = new AudienceService();
  (service as any).getAuthService = () => ({ listUsers });
  return service;
}

test.describe('AudienceService', () => {
  test.beforeAll(() => {
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY_JSON = fakeServiceAccountBase64();
  });

  test('initialises the real Firebase Admin app from the encoded credentials', () => {
    const service = new AudienceService();
    expect(service).toBeTruthy();
    expect(getApps().length).toBeGreaterThan(0);
    expect(getApps()[0]?.options.credential).toBeTruthy();
  });

  test('reuses an existing Firebase app instead of initialising twice', () => {
    new AudienceService();
    const before = getApps().length;
    new AudienceService();
    expect(getApps().length).toBe(before);
  });

  test('getAuth(app) exposes listUsers', () => {
    new AudienceService();
    const auth = getAuth(getApps()[0]!);
    expect(typeof auth.listUsers).toBe('function');
  });

  test('throws a clear error when the credentials variable is missing', async () => {
    const saved = process.env.FIREBASE_SERVICE_ACCOUNT_KEY_JSON;
    await Promise.all(getApps().map((app) => deleteApp(app)));
    delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY_JSON;
    try {
      expect(() => new AudienceService()).toThrow(/FIREBASE_SERVICE_ACCOUNT_KEY_JSON/);
    } finally {
      process.env.FIREBASE_SERVICE_ACCOUNT_KEY_JSON = saved;
    }
  });

  test('listUsersPage maps user records to AudienceMeta', async () => {
    const service = serviceWith(async () => ({
      users: [user('a', 'Tue, 02 Jan 2024 11:30:00 GMT')],
      pageToken: 'next',
    }));

    const page = await service.listUsersPage(10);

    expect(page.nextPageToken).toBe('next');
    expect(page.users).toHaveLength(1);
    expect(page.users[0]).toMatchObject({
      uid: 'a',
      name: 'Name a',
      email: 'a@example.com',
    });
    expect(page.users[0].signUpDate).toContain('2024-01-01');
    expect(page.users[0].lastSignInTime).toContain('2024-01-02');
  });

  test('listUsersPage forwards maxResults and pageToken to Firebase', async () => {
    const calls: Array<[number, string | undefined]> = [];
    const service = serviceWith(async (max, token) => {
      calls.push([max, token]);
      return { users: [] };
    });

    await service.listUsersPage(800, 'tok-1');

    expect(calls).toEqual([[800, 'tok-1']]);
  });

  test('listUsersPage fills defaults for missing profile fields', async () => {
    const service = serviceWith(async () => ({
      users: [{ uid: 'x', metadata: {} }],
      pageToken: 'more',
    }));

    const [row] = (await service.listUsersPage(10)).users;

    expect(row.name).toBe('');
    expect(row.email).toBe('');
    expect(row.photoURL).toMatch(/^https:\/\//);
    expect(row.signUpDate).toBe('');
    expect(row.lastSignInTime).toBe('');
  });

  test('listUsersPage sorts by last sign-in (newest first) only on the final page', async () => {
    const users = [
      user('old', 'Mon, 01 Jan 2024 10:00:00 GMT'),
      user('new', 'Fri, 01 Mar 2024 10:00:00 GMT'),
      user('mid', 'Thu, 01 Feb 2024 10:00:00 GMT'),
    ];

    const finalPage = await serviceWith(async () => ({ users: [...users] })).listUsersPage(
      10,
    );
    expect(finalPage.nextPageToken).toBeNull();
    expect(finalPage.users.map((u) => u.uid)).toEqual(['new', 'mid', 'old']);

    const midPage = await serviceWith(async () => ({
      users: [...users],
      pageToken: 'more',
    })).listUsersPage(10);
    expect(midPage.users.map((u) => u.uid)).toEqual(['old', 'new', 'mid']);
  });

  test('toCsvFromUsers returns an empty string when there are no users', async () => {
    const service = serviceWith(async () => ({ users: [] }));
    expect(await service.toCsvFromUsers()).toBe('');
  });

  test('toCsvFromUsers writes a header row and escapes special characters', async () => {
    const service = serviceWith(async () => ({
      users: [
        user('a', 'Tue, 02 Jan 2024 11:30:00 GMT', {
          displayName: 'Doe, "Jane"',
        }),
        user('b', 'Tue, 02 Jan 2024 11:30:00 GMT'),
      ],
    }));

    const csv = await service.toCsvFromUsers();
    const lines = csv.split('\n');

    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('EMAIL');
    expect(lines[1]).toContain('"Doe, ""Jane"""');
    expect(lines[2]).toContain('b@example.com');
  });
});
