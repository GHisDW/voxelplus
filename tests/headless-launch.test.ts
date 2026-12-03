/**
 * Headless Instance Launch Tests
 *
 * Exercises the real launch pipeline end-to-end for every loader × version
 * combination: create instance → resolve Java → spawn Gradle wrapper → stop.
 *
 * This verifies the platform-specific spawn logic:
 *   - Linux/macOS: `gradlew` spawned directly
 *   - Windows: `gradlew.bat` spawned via cmd.exe
 *
 * We do NOT wait for Minecraft to actually render (that needs Mojang assets
 * and a display). We only verify the Gradle process spawns without immediate
 * failure, then stop it. This catches broken wrappers, missing Java, and
 * wrong launch commands per platform.
 *
 * If no Java runtime is available on the machine, all launch tests are skipped
 * so `npm test` stays green locally. CI installs a JDK and runs them for real.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import { InstanceManager } from '../electron/backend/instances/instanceManager';
import { ProcessManager } from '../electron/backend/processes/processManager';
import { ConfigStore } from '../electron/backend/storage/configStore';
import { CreateInstancePayload, LaunchResult } from '../electron/types';

// Representative matrix covering every loader and its key versions.
// Kept small enough for CI while still touching every loader family.
const LAUNCH_MATRIX: Record<string, string[]> = {
  fabric: ['1.21.1', '1.20.1', '1.19.4', '1.16.5'],
  quilt: ['1.21.1', '1.20.1'],
  neoforge: ['1.21.1', '1.20.4'],
  forge: ['1.20.1', '1.19.4', '1.16.5'],
};

const LAUNCH_TIMEOUT_MS = 30_000;

/** Detect whether a Java runtime is available on PATH / JAVA_HOME. */
function hasJava(): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'java.exe' : 'java', ['-version'], {
      stdio: 'pipe',
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

const JAVA_AVAILABLE = hasJava();

describe('Headless Instance Launch (all loaders × versions)', () => {
  if (!JAVA_AVAILABLE) {
    it.skip('skipped: no Java runtime available on this machine (install a JDK to enable launch tests)', () => {
      // no-op
    });
    return;
  }

  let tempBaseDir: string;

  beforeEach(() => {
    tempBaseDir = path.join(os.tmpdir(), 'voxel-launch-test-' + crypto.randomUUID());
    fs.mkdirSync(tempBaseDir, { recursive: true });
    ConfigStore.setOverrideInstanceDir(tempBaseDir);
    ProcessManager.shutdownAll();
  });

  afterEach(() => {
    ProcessManager.shutdownAll();
    try {
      if (fs.existsSync(tempBaseDir)) {
        fs.rmSync(tempBaseDir, { recursive: true, force: true });
      }
    } catch {
      // best effort
    }
    ConfigStore.setOverrideInstanceDir(null);
  });

  for (const [loader, versions] of Object.entries(LAUNCH_MATRIX)) {
    for (const version of versions) {
      it(`launches ${loader} ${version} on ${process.platform}`, async () => {
        const payload: CreateInstancePayload = {
          name: `launch-test-${loader}-${version.replace(/\./g, '-')}`,
          description: `Launch test ${loader} ${version}`,
          minecraftVersion: version,
          loaderType: loader as 'fabric' | 'quilt' | 'neoforge' | 'forge',
          javaRuntime: 'auto',
          memoryMb: 2048,
          artwork: null,
          item: 'minecraft:grass_block',
          shareSource: 'test',
        };

        // 1. Create the instance (offline, scaffolds Gradle project)
        const instance = await InstanceManager.createInstance(payload);
        expect(instance).toBeDefined();
        expect(instance.instancePath).toBeDefined();
        expect(fs.existsSync(instance.instancePath)).toBe(true);

        // 2. Verify the correct wrapper file exists for this platform
        const wrapperName = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
        const wrapperPath = path.join(instance.instancePath, wrapperName);
        expect(fs.existsSync(wrapperPath)).toBe(true);
        if (process.platform !== 'win32') {
          const stat = fs.statSync(wrapperPath);
          expect(stat.isFile()).toBe(true);
        }

        // 3. Launch — spawns the Gradle wrapper (platform-specific command)
        const launchPromise = ProcessManager.launchInstance(instance.instancePath);
        const timeoutPromise = new Promise<LaunchResult>((_, reject) =>
          setTimeout(() => reject(new Error(`Launch timed out after ${LAUNCH_TIMEOUT_MS}ms`)), LAUNCH_TIMEOUT_MS)
        );

        const result = await Promise.race([launchPromise, timeoutPromise]);
        expect(result.success).toBe(true, `Launch failed: ${result.message ?? '(no message)'} (${result.errorDetails ?? ''})`);
        expect(result.instanceId).toBe(instance.id);

        // 4. Verify the process is tracked as running
        expect(ProcessManager.isRunning(instance.id)).toBe(true);

        // 5. Stop the instance (kills the Gradle process tree)
        const stopped = await ProcessManager.stopInstance(instance.id);
        expect(stopped).toBe(true);
        expect(ProcessManager.isRunning(instance.id)).toBe(false);

        console.log(`✓ ${loader} ${version} launched and stopped on ${process.platform}`);
      });
    }
  }
});
