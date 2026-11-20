# npm audit: remaining vulnerabilities and fix plan

Branch: `sco-3450-clear-high-npm-advisories-in-alpha-course-cms`
State after `npm audit fix`: **15 vulnerabilities (1 low, 14 moderate, 0 high)**. The high-severity `brace-expansion` advisories are already cleared.

Nothing below has been applied yet. This file is the plan.

## Remaining advisories

| Package | Advisory | Dependency path | Scope |
|---|---|---|---|
| `uuid@9.0.1` (<11.1.1) | GHSA-w5hq-g745-h8pq, missing buffer bounds check in v3/v5/v6 | `firebase-admin@13.10.0` → `@google-cloud/firestore`, `@google-cloud/storage` → `google-gax@4.6.1`, `gaxios@6.7.1`, `teeny-request@9.0.0` | **runtime** |
| `minimatch@9.0.9` | GHSA-g3hv-75wg-m249, DoS via globparts amplification | `vite-plugin-dts@4.5.4` → `@vue/language-core@2.2.0` | dev only |
| `glob@10.5.0` / `rimraf@5.0.10` | Same minimatch DoS, via the `google-gax` chain | `@google-analytics/data@5.2.2` → `google-gax@5.0.8` → `rimraf` → `glob` → `minimatch@9.0.9` | **runtime** |
| `esbuild@0.27.7` | GHSA-g7r4-m6w7-qqqr, arbitrary file read on the Windows dev server | `tsup@8.5.1`, `vite@7.3.8` (and `bundle-require`) | dev only, Windows only |

The `esbuild` entry is still listed even though audit says `npm audit fix` resolves it. It needs a separate check (see Fix 3).

## Fix 1: `uuid` (runtime chain)

### Option A: upgrade `firebase-admin` to 14.x (clean fix)

```
npm i firebase-admin@^14.5.1
```

Files touched:

| File | Change |
|---|---|
| `package.json:89` | `devDependencies.firebase-admin` `^13.6.0` → `^14.5.1` |
| `package.json:112` | `peerDependencies.firebase-admin` `^13.6.0` → `^14.5.1`, or widen to `^13.6.0 \|\| ^14.5.1`. This changes the contract for every app that consumes `@story-cms/kit`. Widening avoids forcing them to upgrade. |
| `package-lock.json` | Regenerated |

Code that uses the SDK is limited to **`src/backend/services/audience_service.ts`**:
- L1-3: `import admin from 'firebase-admin'`, `type App, type ServiceAccount` from `firebase-admin/app`, `Auth, type UserRecord` from `firebase-admin/auth`
- L100-109: `admin.apps`, `admin.initializeApp`, `admin.credential.cert`
- L29, L55, L117: `admin.auth(app)` and `listUsers`

To verify: read the `firebase-admin` 14 release notes for breaking changes to the default export and `admin.apps`. If the default `admin` namespace import is removed, L1 and L100-117 need to move to the modular imports (`initializeApp`, `getApps`, `cert`, `getAuth`).

Also affected: `vite.config.mts:53` lists `firebase-admin` in `rollupOptions.external`. It needs no change.

### Option B: `overrides` (minimal change)

```json
"overrides": { "uuid": "^11.1.1" }
```

| File | Change |
|---|---|
| `package.json` | Add a top-level `overrides` block |
| `package-lock.json` | Regenerated |

No source change and no change to the peer contract. The Google libraries only call `uuid.v4()`, which is the same in v9 and v11. This forces a version the parent packages haven't declared, so it needs a smoke test of the audience service.

## Fix 2: `minimatch` / `glob`

### 2a. `vite-plugin-dts` (dev only)

```
npm i -D vite-plugin-dts@^5.1.2
```

| File | Change |
|---|---|
| `package.json:100` | `^4.5.4` → `^5.1.2` |
| `package-lock.json` | Regenerated |
| `vite.config.mts:3, 23-25` | `import dts from 'vite-plugin-dts'` and `dts({ tsconfigPath: 'tsconfig.frontend.json' })`. Check the v5 options for renames. |
| `tsconfig.frontend.json` | Read by the plugin. Check that the declaration output is unchanged. |

The `uiTypesEntry()` plugin in `vite.config.mts:9-15` writes `dist/frontend/main.d.ts` after the build. It depends on the declaration output layout (`./src/frontend/index`), so **confirm the generated `.d.ts` paths did not move**.

### 2b. `glob` / `rimraf` via `google-gax@5.0.8`

This comes from `@google-analytics/data`, which is not touched by Fix 1. It is not a direct dependency of this repo. Options:
- Check whether a newer `@google-analytics/data` pulls a patched `google-gax`. `npm i @google-analytics/data@latest` would update `package.json` (peer `^5.2.1` and the dev entry) and the lock file.
- Otherwise leave it, or add an `overrides` entry for `rimraf`. The audit's own "fix" path for this chain goes through `firebase-admin`, so recheck after Fix 1.

Code using it: grep for `@google-analytics/data` in `src/backend`. Only the import sites would be affected, and only if the major version changes.

## Fix 3: `esbuild`

Audit says `npm audit fix` resolves it, but `esbuild@0.27.7` is still installed. Steps:
1. `npm ls esbuild` shows a single `0.27.7` copy under `tsup` and `vite`.
2. `npm view esbuild versions` to find the patched release.
3. Try `npm update esbuild`, or `overrides: { "esbuild": "<patched>" }`.

Files touched: `package.json` (optional `overrides`) and `package-lock.json`.
Note: `optionalDependencies` at `package.json:141` pins `@esbuild/linux-x64@^0.25.4`, which is a different version from the one installed. Keep it in sync with the esbuild version, or drop it if it is no longer needed.

## Features affected in the kit

| Fix | Kit feature | Where it lives | Risk if broken |
|---|---|---|---|
| `uuid` / `firebase-admin` (Fix 1) | **Audience** (Firebase Auth user list in the CMS) | Backend: `src/backend/services/audience_service.ts` (`AudienceService.listUsersPage`, `listUsers`), exported from `src/backend/index.ts:36`. Scaffolded into host apps by `src/backend/configure.ts` (L116 controller stub, L139 routes stub, L202/L256 the `FIREBASE_SERVICE_ACCOUNT_KEY_JSON` env var) via `stubs/controllers/audience_controller.stub` and `stubs/routes/audience.stub`. Enabled as the `'audience'` feature in `src/backend/define_config.ts:43`. Frontend: `src/frontend/audience/audience-index.vue`, `components/audience-row.vue`, `src/shared/audience_helpers.ts`. | The Audience page shows an empty list. The controller swallows errors in a `catch` and returns `[]`, so a break would be **silent**. |
| `uuid` via `google-gax` (Fix 1) | **Firebase Storage / Firestore clients** | Pulled in by `firebase-admin`. The kit only uses `firebase-admin/auth`, so there is no direct code path. | Low. It is only a transitive dependency. |
| `glob` / `rimraf` via `google-gax@5` (Fix 2b) | **Analytics** (GA4 stats and invitation stats) | Backend: `src/backend/services/analytics_service.ts` (`Analytics`, `report()`, `getInvitationStats()`, `BetaAnalyticsDataClient`). Scaffolded via `stubs/controllers/analytics_controller.stub` (L29, L64-65). | Dashboard and invitation statistics fail to load. Only if the `@google-analytics/data` major version changes. |
| `minimatch` / `vite-plugin-dts` (Fix 2a) | **Frontend library build and type declarations** (`@story-cms/kit/ui`) | `vite.config.mts` (dts plugin + `uiTypesEntry`), output `dist/frontend/main.d.ts` and `dist/frontend/**`. Every host app's Vue/TS typing for kit components depends on it. | Host apps lose types or fail type-check. The runtime build is not affected. |
| `esbuild` (Fix 3) | **Backend build (`tsup`) and the Histoire dev/story server** | `package.json` `tsup` block, `vite.config.mts`, `histoire.config.ts`. | Build or `npm run dev` failures. No runtime impact for host apps. |

Test coverage: baseline tests were added **before** any dependency change (they pass on the current versions):
- `tests/unit/audience_service.spec.ts` initialises the real `firebase-admin` app (default export, `apps`, `credential.cert`, `auth`) and stubs only `listUsers`. It covers record mapping, paging, sort-on-final-page, and CSV escaping.
- `tests/unit/analytics_service.spec.ts` constructs the real `BetaAnalyticsDataClient` and stubs only `runReport`. It covers `report()` and `getInvitationStats()` request filters and sums.
- `tests/unit/helpers/fake_google_credentials.ts` generates a throwaway service account, so no real credentials or network are needed.

These cannot prove real Firebase or GA calls still work, so keep one manual check after the `firebase-admin` upgrade: open the Audience page in a host app, confirm users load, and scroll to page 2 (the `pageToken` path).

## Verification after each fix

```
npm audit
npm run build        # types:build, ui:build, backend:build, copy:templates
npm test             # playwright unit tests
npm run lint
```

Also check `dist/frontend/main.d.ts` and `dist/backend/services/audience_service.js` after the build. Manually smoke test the Audience feature (see above) if any `firebase-admin` change is made.

## Suggested order

1. Fix 2a, `vite-plugin-dts`. Dev only, low risk.
2. Fix 3, `esbuild`. Dev only.
3. Fix 1. Option A if the team is happy to move the peer range, otherwise Option B.
4. Fix 2b. Recheck `npm audit` after Fix 1, then decide.

Each fix should be its own commit so it can be reverted independently.

## Progress log

### Fix 2b: `@google-analytics/data` 5.2.2 → 7.3.0 (done, uncommitted)
- Kit: `package.json` dev and peer ranges set to `^7.3.0`. `google-gax` moves 5.0.8 → 6.17.0 and the `rimraf` → `glob` chain is gone. Audit went 15 → 13.
- Kit checks: `tsc -p tsconfig.backend.json` clean, unit suite 352 passed, `npm run build` ok.
- `@alpha/course-cms` (branch `sco-3450-clear-high-npm-advisories-in-alpha-course-cms`): linked to the local kit (`file:../../@story-cms/kit`) with `@google-analytics/data@^7.3.0`.
  - Live GA4 call (property `408998634`, read only), v7 vs v5 baseline:
    - `Analytics.report()` is **OK** and returns identical numbers on v5 and v7.
    - `Analytics.getInvitationStats(1, 'en')` fails with `3 INVALID_ARGUMENT` on **both** v5 and v7. This is pre-existing and not caused by the upgrade, likely because the `customEvent:invitation_id` or `customEvent:language` custom dimensions are not registered on that property. It needs a separate look.
  - `npm run typecheck` in course-cms shows errors in unrelated files (controllers, tests). They come from the symlinked kit resolving its own copy of `@adonisjs/lucid`, not from analytics. Recheck once the kit is installed from a tag instead of `file:`.
- Open item: v7 logs "`credentials` option is deprecated, use the `auth` constructor" from `initializeClient()` in `src/backend/services/analytics_service.ts`.
- Before merging: restore course-cms's `@story-cms/kit` dependency to a git tag that contains this change.
