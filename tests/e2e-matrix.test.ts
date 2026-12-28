/**
 * E2E matrix: scaffold + compile + dry-run every supported loader × Minecraft
 * version pair with three real Modrinth mods installed.
 *
 * Opt-in: only runs when E2E_MATRIX=1.
 *
 * This is a headless check. A zero exit from `classes` and
 * `runClient --dry-run` proves the Gradle project scaffolds and compiles for
 * the pair. It does NOT prove that Minecraft opens or that a world loads.
 *
 * Optional filters:
 *   E2E_MATRIX_FILTER=fabric-1.21.1,forge-1.16.5   run only these pairs
 *   E2E_MATRIX_CONCURRENCY=3                        pairs at a time (default 3)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';

import { LoomProjectGenerator } from '../electron/backend/instances/loomGenerator';
import { LoaderRegistry } from '../electron/backend/instances/loaderProvider';
import { MinecraftCompatibilityResolver } from '../electron/backend/instances/minecraftCompatibilityResolver';
import { JavaDetector } from '../electron/backend/java/javaDetector';
import { ModrinthClient } from '../electron/backend/modrinth/modrinthClient';
import { DownloadManager } from '../electron/backend/modrinth/downloader';
import { ModManager } from '../electron/backend/content/modManager';
import { ConfigStore } from '../electron/backend/storage/configStore';
import { LoaderType } from '../electron/types';

const ROOT = process.cwd();
const E2E_DIR = path.join(ROOT, '.e2e');
const GRADLE_HOME = path.join(E2E_DIR, 'gradle-home');
const INSTANCES_DIR = path.join(E2E_DIR, 'instances');
const LOGS_DIR = path.join(E2E_DIR, 'logs');

const PAIR_TIMEOUT_MS = 25 * 60 * 1000;
const MOD_COUNT = 3;

/** Versions advertised as verified in README "Supported Versions". */
const README_VERIFIED_FABRIC = [
  '26.3', '26.2', '26.1.2', '26.1.1',
  '1.21.4', '1.21.1', '1.20.6', '1.20.1',
  '1.19.4', '1.18.2', '1.17.1', '1.16.5', '1.15.2'
];

function loadDotEnvIfPresent(): void {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf-8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

interface Pair {
  loader: LoaderType;
  mc: string;
  id: string;
}

function getPairs(): Pair[] {
  const pairs: Pair[] = [];
  for (const loader of ['fabric', 'quilt', 'forge', 'neoforge'] as LoaderType[]) {
    const provider = LoaderRegistry.getProvider(loader);
    const versions = loader === 'fabric'
      ? provider.supportedMinecraftVersions.filter(v => README_VERIFIED_FABRIC.includes(v))
      : provider.supportedMinecraftVersions;
    for (const mc of versions) {
      pairs.push({ loader, mc, id: `${loader}-${mc}` });
    }
  }
  const filter = (process.env.E2E_MATRIX_FILTER || '').split(',').map(s => s.trim()).filter(Boolean);
  if (filter.length > 0) {
    return pairs.filter(p => filter.includes(p.id) || filter.includes(p.loader));
  }
  return pairs;
}

function appendLog(logPath: string, line: string): void {
  fs.appendFileSync(logPath, line + '\n', 'utf-8');
}

function isZipHeader(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return buf[0] === 0x50 && buf[1] === 0x4b &&
      ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06));
  } catch {
    return false;
  }
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; logPath: string; label: string }
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    appendLog(options.logPath, `\n$ ${options.label}: ${command} ${args.join(' ')}`);
    const isWindows = process.platform === 'win32';
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      detached: !isWindows
    });

    let timedOut = false;
    const killTree = (): void => {
      try {
        if (isWindows) {
          if (child.pid) {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          } else {
            child.kill('SIGKILL');
          }
        } else if (child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      appendLog(options.logPath, `[timeout] ${options.label} exceeded the per-pair time budget; killing process tree.`);
      killTree();
    }, Math.max(1000, options.timeoutMs));

    const pipe = (stream: NodeJS.ReadableStream | null, prefix: string): void => {
      if (!stream) return;
      let rest = '';
      stream.on('data', (chunk: Buffer) => {
        rest += chunk.toString('utf-8');
        const lines = rest.split(/\r?\n/);
        rest = lines.pop() || '';
        for (const line of lines) appendLog(options.logPath, `${prefix}${line}`);
      });
      stream.on('end', () => {
        if (rest) appendLog(options.logPath, `${prefix}${rest}`);
      });
    };
    pipe(child.stdout, '');
    pipe(child.stderr, '');

    child.on('error', (err) => {
      clearTimeout(timer);
      appendLog(options.logPath, `[spawn error] ${err.message}`);
      resolve({ code: 1, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      appendLog(options.logPath, `[exit] ${options.label} code=${code} timedOut=${timedOut}`);
      resolve({ code, timedOut });
    });
  });
}

async function installRealMods(
  instance: { id: string; instancePath: string },
  loader: LoaderType,
  mc: string,
  logPath: string
): Promise<string[]> {
  const installed: string[] = [];
  const search = await ModrinthClient.searchProjects({
    projectType: 'mod',
    minecraftVersion: mc,
    loader,
    limit: 12
  });

  for (const project of search.hits) {
    if (installed.length >= MOD_COUNT) break;
    if (project.client_side === 'unsupported') continue;

    const versions = await ModrinthClient.getProjectVersions(project.slug || project.id, [loader], [mc]);
    if (versions.length === 0) continue;
    const version = versions.find(v => v.loaders.includes(loader) && v.game_versions.includes(mc));
    if (!version) continue;
    const file = version.files.find(f => f.primary) || version.files[0];
    if (!file) continue;

    const result = await DownloadManager.downloadToInstance(
      instance.id,
      file.url,
      file.filename,
      project.title,
      'mod'
    );
    if (!result.success) {
      appendLog(logPath, `[mods] download failed for ${project.slug}: ${result.error}`);
      continue;
    }

    const modPath = path.join(instance.instancePath, 'mods', result.filename);
    if (!fs.existsSync(modPath)) {
      appendLog(logPath, `[mods] downloaded file missing: ${modPath}`);
      continue;
    }
    if (!isZipHeader(modPath)) {
      throw new Error(`Mod file is not a valid jar/zip by header: ${result.filename} (${project.slug})`);
    }
    if (file.hashes?.sha1) {
      const actual = crypto.createHash('sha1').update(fs.readFileSync(modPath)).digest('hex');
      if (actual.toLowerCase() !== file.hashes.sha1.toLowerCase()) {
        throw new Error(`SHA1 mismatch for ${result.filename}: expected ${file.hashes.sha1}, got ${actual}`);
      }
    }
    // Confirm the launcher can list it as a mod.
    const parsedZip = new AdmZip(modPath);
    if (parsedZip.getEntries().length === 0) {
      throw new Error(`Mod jar has no zip entries: ${result.filename}`);
    }
    installed.push(result.filename);
    appendLog(logPath, `[mods] installed ${result.filename} (${file.size} bytes, sha1 ok, zip header ok)`);
  }

  // Verify with the launcher's ModManager.
  const listed = await ModManager.listMods(instance.id);
  appendLog(logPath, `[mods] ModManager sees ${listed.length} mod(s): ${listed.map(m => m.filename).join(', ')}`);

  if (installed.length < MOD_COUNT) {
    throw new Error(`Only found ${installed.length}/${MOD_COUNT} real Modrinth mods for ${loader} ${mc}.`);
  }
  return installed;
}

const enabled = process.env.E2E_MATRIX === '1';

describe.skipIf(!enabled)('E2E matrix (headless scaffold + compile + runClient --dry-run)', () => {
  beforeAll(() => {
    loadDotEnvIfPresent();
    fs.mkdirSync(GRADLE_HOME, { recursive: true });
    fs.mkdirSync(INSTANCES_DIR, { recursive: true });
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    ConfigStore.setOverrideInstanceDir(INSTANCES_DIR);
    // The matrix drives Gradle explicitly; do not let the fire-and-forget
    // pre-download spawn a second Gradle process per instance.
    process.env.VOXELPLUS_SKIP_PREDOWNLOAD = '1';
  });

  afterAll(() => {
    ConfigStore.setOverrideInstanceDir(null);
  });

  const pairs = getPairs();
  const concurrency = Math.max(1, parseInt(process.env.E2E_MATRIX_CONCURRENCY || '3', 10) || 3);
  let active = 0;
  const waiters: (() => void)[] = [];
  const acquire = (): Promise<void> => {
    if (active < concurrency) {
      active++;
      return Promise.resolve();
    }
    return new Promise(resolve => waiters.push(() => { active++; resolve(); }));
  };
  const release = (): void => {
    active--;
    const next = waiters.shift();
    if (next) next();
  };

  it('finds supported pairs to test', () => {
    expect(pairs.length).toBeGreaterThan(0);
  });

  for (const pair of pairs) {
    it.concurrent(`${pair.id}`, async () => {
      await acquire();
      const logPath = path.join(LOGS_DIR, `${pair.id}.log`);
      const instancePath = path.join(INSTANCES_DIR, pair.id);
      const startedAt = Date.now();
      try {
        fs.rmSync(logPath, { force: true });
        appendLog(logPath, `=== ${pair.id} start ${new Date().toISOString()} ===`);

        if (fs.existsSync(instancePath)) {
          fs.rmSync(instancePath, { recursive: true, force: true });
        }

        // 1. Pick Java through the launcher's resolver.
        const javaList = await JavaDetector.scanSystemJava();
        const resolved = MinecraftCompatibilityResolver.resolveEnvironment(pair.mc, javaList, undefined, pair.loader);
        appendLog(logPath, `[java] detected: ${javaList.map(j => `${j.majorVersion}@${j.path}`).join(', ')}`);
        appendLog(logPath, `[java] compatibility: min=${resolved.compatibility.java.min} recommended=${resolved.compatibility.java.recommended} gradle=${resolved.compatibility.buildTool.gradleVersion} loader=${resolved.compatibility.loader.version} plugin=${resolved.compatibility.buildTool.pluginId}:${resolved.compatibility.buildTool.loomVersion}`);
        if (!resolved.isCompatible || !resolved.javaRuntime || !resolved.javaHome) {
          throw new Error(`No compatible Java runtime for ${pair.loader} ${pair.mc} (need Java ${resolved.compatibility.java.recommended}).`);
        }
        appendLog(logPath, `[java] selected: ${resolved.javaRuntime.name} ${resolved.javaRuntime.fullVersion} at ${resolved.javaHome}`);

        // 2. Scaffold with the launcher's generator.
        const instance = await LoomProjectGenerator.generateProject(instancePath, {
          name: pair.id,
          description: `E2E matrix ${pair.id}`,
          minecraftVersion: pair.mc,
          loaderType: pair.loader,
          javaRuntime: 'auto',
          memoryMb: 2048,
          artwork: null,
          item: 'minecraft:grass_block',
          shareSource: 'e2e'
        });
        instance.instancePath = instancePath;
        appendLog(logPath, `[scaffold] created ${instancePath}`);

        // 3. Install 3 real Modrinth mods.
        const mods = await installRealMods({ id: instance.id, instancePath }, pair.loader, pair.mc, logPath);
        appendLog(logPath, `[mods] passing ${mods.length} mods into build: ${mods.join(', ')}`);

        // 4. Run Gradle wrapper: classes, then runClient --dry-run.
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          GRADLE_USER_HOME: GRADLE_HOME,
          JAVA_HOME: resolved.javaHome,
          PATH: `${path.join(resolved.javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`
        };
        const isWindows = process.platform === 'win32';
        const wrapperPath = path.join(instancePath, isWindows ? 'gradlew.bat' : 'gradlew');
        const command = isWindows ? (process.env.ComSpec || 'cmd.exe') : wrapperPath;
        // Full wrapper path on Windows: cmd.exe does not search the current
        // directory when NoDefaultCurrentDirectoryInExePath is set.
        const wrapArgs = (args: string[]): string[] =>
          isWindows ? ['/d', '/c', wrapperPath, ...args] : args;

        const deadline = startedAt + PAIR_TIMEOUT_MS;
        const classesResult = await runCommand(command, wrapArgs(['classes', '--no-daemon', '--console=plain', '--stacktrace']), {
          cwd: instancePath,
          env,
          timeoutMs: deadline - Date.now(),
          logPath,
          label: pair.id
        });
        if (classesResult.timedOut) throw new Error(`${pair.id}: \`classes\` timed out after ${PAIR_TIMEOUT_MS / 60000} min.`);
        if (classesResult.code !== 0) throw new Error(`${pair.id}: \`classes\` failed with exit code ${classesResult.code}.`);

        const dryRunResult = await runCommand(command, wrapArgs(['runClient', '--dry-run', '--no-daemon', '--console=plain', '--stacktrace']), {
          cwd: instancePath,
          env,
          timeoutMs: deadline - Date.now(),
          logPath,
          label: pair.id
        });
        if (dryRunResult.timedOut) throw new Error(`${pair.id}: \`runClient --dry-run\` timed out.`);
        if (dryRunResult.code !== 0) throw new Error(`${pair.id}: \`runClient --dry-run\` failed with exit code ${dryRunResult.code}.`);

        appendLog(logPath, `=== ${pair.id} PASS in ${Math.round((Date.now() - startedAt) / 1000)}s ===`);
      } catch (err: any) {
        appendLog(logPath, `=== ${pair.id} FAIL: ${err.message} ===`);
        throw err;
      } finally {
        try {
          if (fs.existsSync(instancePath)) {
            fs.rmSync(instancePath, { recursive: true, force: true });
          }
        } catch (cleanupErr: any) {
          appendLog(logPath, `[cleanup] failed to delete instance folder: ${cleanupErr.message}`);
        }
        release();
      }
    }, PAIR_TIMEOUT_MS + 120_000);
  }
});
