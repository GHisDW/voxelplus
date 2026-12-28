# Voxel⁺ 1.3.0 — Release Notes

## Highlights

### New pixel look
- New pixel theme with block textures and zero rounded corners.
- Dark and Light themes, plus "Follow System".
- Seven artwork presets per instance: Lush Caves, Cherry Grove, Deep Dark, Nether Fortress, The End, Sunset Plains, Mountain Vista.
- Instances page is now a home shelf with one Play action per instance.
- Extras group in the sidebar: Player, Shop, Arcade, Logs.

### Instance details
- Tabs for Overview, Mods, Packs, Shaders, Logs and Extras.
- Logs tab shows the live launch and setup log with filters.
- Extras tab opens Player, Shop, Arcade and Logs for that instance.

### Create instance
- Loader picker for Fabric, Quilt, Forge and NeoForge.
- Version grid shows only verified Minecraft versions, marked with "✓ Verified".
- Setup checklist driven by real log lines from the project generator.
- Three new setup log lines in the project generator.

### Local-only
- Cloud accounts, cloud sync and the backend server were removed. The launcher is local-only again.

## Fixes
- Windows: the launcher now gives `cmd.exe` the full path to `gradlew.bat` for launch, pre-download and the E2E matrix runner. Before, `cmd.exe` could not find the wrapper when `NoDefaultCurrentDirectoryInExePath` was set.
- Gradle wrapper network timeout raised from 10 s to 60 s, so slow connections can finish the Gradle download.
- Loader profiles and project templates fixed for Fabric, Quilt, Forge and NeoForge (loader Gradle version, executable wrapper, Forge/NeoForge templates, Quilt mappings).

## Headless loader matrix (Windows)
- New opt-in test: `tests/e2e-matrix.test.ts` (runs only with `E2E_MATRIX=1`).
- Each pair creates an instance, installs 3 real Modrinth mods (SHA1 and zip header checked), runs Gradle `classes`, then `runClient --dry-run`.
- Result on Windows: 26 of 33 pairs passed (Fabric 13, Quilt 7, Forge 6). The other 7 pairs (Forge 1.16.5 and the 6 NeoForge pairs) did not finish on Windows because the PC went offline during the run; they are not confirmed on Windows.
- This is a headless build check only. It does not prove that Minecraft opens or that a world loads.

## Downloads
- `VoxelPlus-Portable-1.3.0.exe` — portable, single file, no install.
- `VoxelPlus-1.3.0-x64.zip` — unpacked folder version.

## Notes
- The portable exe is not code-signed. Windows SmartScreen may ask for confirmation on first run.
- Windows only in this build (x64).
