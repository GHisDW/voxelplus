import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

interface CloudConfigFile {
  apiUrl?: string;
}

function configPath(): string {
  const dir = app ? app.getPath('userData') : path.join(process.cwd(), '.voxelplus');
  return path.join(dir, 'cloud-config.json');
}

function readFile(): CloudConfigFile {
  try {
    if (fs.existsSync(configPath())) {
      return JSON.parse(fs.readFileSync(configPath(), 'utf-8'));
    }
  } catch {
    // Corrupt config → treat as unconfigured rather than crashing the app.
  }
  return {};
}

function isAllowedApiUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    // Plain HTTP is only acceptable for local development servers.
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

/**
 * Resolves the Voxel+ cloud API base URL.
 * Priority: VOXEL_API_URL env var → userData/cloud-config.json → null.
 */
export function getApiUrl(): string | null {
  const envUrl = process.env.VOXEL_API_URL?.trim();
  if (envUrl && isAllowedApiUrl(envUrl)) return envUrl.replace(/\/+$/, '');
  const fileUrl = readFile().apiUrl?.trim();
  if (fileUrl && isAllowedApiUrl(fileUrl)) return fileUrl.replace(/\/+$/, '');
  return null;
}

export function setApiUrl(url: string | null): void {
  const file = readFile();
  if (url === null) {
    delete file.apiUrl;
  } else {
    const normalized = url.trim().replace(/\/+$/, '');
    if (!isAllowedApiUrl(normalized)) {
      throw new Error('API URL must be https:// (or http://localhost for development).');
    }
    file.apiUrl = normalized;
  }
  const target = configPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(file, null, 2), 'utf-8');
}
