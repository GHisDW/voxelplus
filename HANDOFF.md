# Voxel+ handoff — cloud removal and launch matrix test

Saved: 2026-12-27. Branch: `voxel-new` (local, not pushed).

## Done

- Removed the cloud integration by reverting commits `3785ee7`, `f7704e5`, `83ace2a`.
  The app is local-only again (last local state = `b981e82`).
- Deleted `server/`, `supabase/`, `render.yaml`, `docs/CLOUD_ACCOUNTS.md`,
  `tests/cloud-accounts.test.ts`, `electron/backend/cloud/`, `AccountPage.ts`.
- Removed the Account page, `account:*` IPC channels and the cloud sync hooks.
- `npm run build` passes.
- `npx vitest run`: 190 pass, 6 fail in 3 files
  (`comprehensive-instance`, `java-detector-perf`, `lifecycle-guards`).
  The same tests fail on `main`, so the cloud removal did not cause them.
- Root `node_modules` is installed. `server/node_modules` was deleted.

The changes are **not committed**. Run `git status` first.

## Test decisions the user gave

1. **What counts as pass:** headless build check per pair. Create the instance,
   install 3 real Modrinth mods, run Gradle `classes` and a `runClient --dry-run`.
   No game window. The real client cannot start invisibly on Windows.
2. **Matrix:** the 13 verified versions from the README, on each loader that
   supports them (Fabric 13, Quilt 5, Forge 4, NeoForge 3 = 25 pairs).
   README versions: 26.3, 26.2, 26.1.2, 26.1.1, 1.21.4, 1.21.1, 1.20.6,
   1.20.1, 1.19.4, 1.18.2, 1.17.1, 1.16.5, 1.15.2.
3. **Batches:** 3 pairs at a time. Delete each pair's instance files when done.
4. **Java:** user says all JDKs are present; install any missing one.
   Found: JDK 21 (Temurin), JDK 25 (Microsoft), JRE 8 (not a full JDK).
5. **On failure:** report first, no fixes until the user reviews.

## Machine facts

- Windows, workspace `D:\voxelplus`, 414 GB free on D:.
- `JAVA_HOME` = `C:\Program Files\Eclipse Adoptium\jdk-21.0.13.9-hotspot`.
- Node v24.13.1. `bash` is Git Bash.

## Next step (not started)

Add `tests/e2e-matrix.test.ts`, guarded by `E2E_MATRIX=1` so normal
`npm test` stays green. Per pair:

1. `ConfigStore.setOverrideInstanceDir('.e2e/instances')`.
2. `InstanceManager.createInstance({loaderType, minecraftVersion})`.
3. `JavaDetector.scanSystemJava()` then
   `MinecraftCompatibilityResolver.resolveEnvironment(mc, runtimes, 'auto', loader)`.
4. `ModrinthClient.searchProjects()` + `getProjectVersions()`; download 3 jars
   into `mods/` (verify the PK zip header).
5. Run `gradlew.bat --no-daemon --console=plain classes` then `runClient --dry-run`
   with `JAVA_HOME` from step 3 and `GRADLE_USER_HOME=.e2e/gradle-home`.
   Timeout 25 min; kill the process tree with `taskkill /T /F`.
6. Save per-pair log to `.e2e/logs/`, record the result in `.e2e/report.json`,
   then delete the instance folder.

Likely failure points to watch: Java 8 for 1.16.5 (Gradle 7.6 needs a JDK, and
only a JRE 8 is installed), Loom/NeoForge plugin downloads, and 26.x profiles.

## Lid and power

The user approved changing the lid action to "do nothing" for the test and
restoring it after. **This was not done.** No power setting changed.
That change needs administrator approval (`powercfg`), and Windows still
suspends on sleep, so no test can run while the laptop sleeps.

## Hard limits to repeat to the user

- A real Minecraft client always opens a window on Windows. There is no
  headless client. A second desktop session or a Linux Xvfb host would be
  needed, and Linux cannot run a Windows `.exe` launcher.
- Docker on Linux cannot run Windows containers.
- No cloud chat move exists in this app. This file is the handoff.
