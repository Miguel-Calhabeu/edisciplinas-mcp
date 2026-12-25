/**
 * Configuration loader for E-Disciplinas MCP
 *
 * Handles secure token storage and configuration management.
 * Token is never exposed in logs, diagnostics, or model output.
 * Never accepts passwords. One secure token storage path.
 *
 * Cross-platform config paths:
 *   macOS:   ~/Library/Application Support/edisciplinas/config.json
 *   Linux:   ~/.config/edisciplinas/config.json   (respects XDG_CONFIG_HOME)
 *   Windows: %APPDATA%\edisciplinas\config.json
 *
 * Override: EDISCIPLINAS_CONFIG env var (validated as regular file, non-symlink)
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { z } from 'zod';

const ConfigSchema = z.object({
  baseUrl: z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
    } catch {
      return false;
    }
  }, 'Base URL must use HTTPS without credentials or query parameters').default('https://edisciplinas.usp.br'),
  token: z.string().regex(/^[a-zA-Z0-9]{32}$/, 'Token must be 32 alphanumeric characters'),
  timeout: z.number().min(1000).max(120000).default(30000),
  rateLimit: z.number().min(100).max(10000).default(1000),
  maxFileDownloadBytes: z.number().min(1024).max(500 * 1024 * 1024).default(50 * 1024 * 1024),
});

export type Config = z.infer<typeof ConfigSchema>;

const CONFIG_DIR_NAME = 'edisciplinas';
const CONFIG_FILE_NAME = 'config.json';
const NO_FOLLOW_FLAG = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const DIRECTORY_FLAG = (fs.constants as { O_DIRECTORY?: number }).O_DIRECTORY ?? 0;

type OpenDirectory = {
  path: string;
  fd?: number;
};

function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export function redactToken(text: string, token?: string): string {
  let redacted = token ? text.split(token).join('[REDACTED_TOKEN]') : text;
  redacted = redacted.replace(/([?&](?:wstoken|token)=)[^&\s]+/gi, '$1[REDACTED_TOKEN]');
  redacted = redacted.replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, '[REDACTED_TOKEN]');
  return redacted;
}

function redactConfigUrl(url: string): string {
  return redactToken(url);
}

function parseConfig(data: unknown): Config {
  try {
    return ConfigSchema.parse(data);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issues = error.issues.map(i => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
      throw new Error(`Invalid configuration:\n${redactToken(issues)}`);
    }
    throw error;
  }
}

function isBenignMacAlias(directoryPath: string): boolean {
  if (process.platform !== 'darwin') return false;
  const aliases = ['/etc', '/tmp', '/var'];
  if (!aliases.includes(directoryPath)) return false;
  return fs.realpathSync.native(directoryPath) === path.join('/private', directoryPath);
}

function assertSafeConfigParents(configPath: string): void {
  let current = path.dirname(configPath);

  while (true) {
    try {
      const stats = fs.lstatSync(current);
      if (stats.isSymbolicLink() && !isBenignMacAlias(current)) {
        throw new Error(
          `Config directory is a symlink: ${current}\n` +
          'For security, use regular directories for the config path.'
        );
      }
      if (!stats.isDirectory() && !(stats.isSymbolicLink() && isBenignMacAlias(current))) {
        throw new Error(`Config parent is not a directory: ${current}`);
      }
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error;
      }
    }

    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function openDirectoryNoFollow(directoryPath: string, createMissing: boolean): OpenDirectory {
  assertSafeConfigParents(path.join(directoryPath, CONFIG_FILE_NAME));

  if (process.platform === 'win32') {
    if (createMissing) {
      fs.mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
      assertSafeConfigParents(path.join(directoryPath, CONFIG_FILE_NAME));
    }
    return { path: fs.realpathSync.native(directoryPath) };
  }

  if (createMissing) {
    fs.mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
    assertSafeConfigParents(path.join(directoryPath, CONFIG_FILE_NAME));
  }
  const resolvedPath = fs.realpathSync.native(directoryPath);

  const directoryFd = fs.openSync(resolvedPath, fs.constants.O_RDONLY | DIRECTORY_FLAG | NO_FOLLOW_FLAG);
  try {
    const openedStats = fs.fstatSync(directoryFd);
    const pathStats = fs.statSync(resolvedPath);
    const configuredPath = fs.realpathSync.native(directoryPath);
    if (
      configuredPath !== resolvedPath ||
      openedStats.dev !== pathStats.dev ||
      openedStats.ino !== pathStats.ino
    ) {
      throw new Error(`Config directory changed while opening: ${directoryPath}`);
    }
    fs.fchmodSync(directoryFd, 0o700);
    return { path: resolvedPath, fd: directoryFd };
  } catch (error) {
    fs.closeSync(directoryFd);
    throw error;
  }
}

function openConfigFile(configPath: string, flags: number, mode?: number, createParents = false): number {
  if (process.platform === 'win32') {
    const configDir = path.dirname(configPath);
    const directory = openDirectoryNoFollow(configDir, createParents);
    const filePath = path.join(directory.path, path.basename(configPath));
    const directoryStats = fs.lstatSync(directory.path);
    if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
      throw new Error(`Config directory changed while opening: ${configPath}`);
    }

    let expectedFileStats: fs.Stats | undefined;
    try {
      expectedFileStats = fs.lstatSync(filePath);
      if (expectedFileStats.isSymbolicLink() || !expectedFileStats.isFile()) {
        throw new Error(`Config path changed while opening: ${configPath}`);
      }
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }

    let openFlags = flags & ~fs.constants.O_TRUNC;
    if (!expectedFileStats && (flags & fs.constants.O_CREAT)) {
      openFlags |= fs.constants.O_EXCL;
    }
    const fileFd = fs.openSync(filePath, openFlags, mode);
    try {
      assertSafeConfigParents(configPath);
      const currentConfigDir = fs.realpathSync.native(configDir);
      const currentDirectoryStats = fs.lstatSync(directory.path);
      const pathStats = fs.lstatSync(filePath);
      const openedStats = fs.fstatSync(fileFd);
      if (
        currentConfigDir !== directory.path ||
        currentDirectoryStats.isSymbolicLink() ||
        !currentDirectoryStats.isDirectory() ||
        currentDirectoryStats.dev !== directoryStats.dev ||
        currentDirectoryStats.ino !== directoryStats.ino ||
        pathStats.isSymbolicLink() ||
        !pathStats.isFile() ||
        (expectedFileStats !== undefined && (
          pathStats.dev !== expectedFileStats.dev ||
          pathStats.ino !== expectedFileStats.ino
        )) ||
        openedStats.dev !== pathStats.dev ||
        openedStats.ino !== pathStats.ino
      ) {
        throw new Error(`Config path changed while opening: ${configPath}`);
      }
      return fileFd;
    } catch (error) {
      fs.closeSync(fileFd);
      throw error;
    }
  }

  const directory = openDirectoryNoFollow(path.dirname(configPath), createParents);
  const directoryFd = directory.fd;
  if (directoryFd === undefined) throw new Error('Config directory handle unavailable');
  try {
    const filePath = path.join(directory.path, path.basename(configPath));
    const fileFd = fs.openSync(
      filePath,
      (flags & ~fs.constants.O_TRUNC) | NO_FOLLOW_FLAG,
      mode,
    );
    try {
      const openedFileStats = fs.fstatSync(fileFd);
      const pathFileStats = fs.statSync(filePath);
      const openedDirectoryStats = fs.fstatSync(directoryFd);
      const pathDirectoryStats = fs.statSync(directory.path);
      const configuredDirectoryPath = fs.realpathSync.native(path.dirname(configPath));
      if (
        openedFileStats.dev !== pathFileStats.dev ||
        openedFileStats.ino !== pathFileStats.ino ||
        openedDirectoryStats.dev !== pathDirectoryStats.dev ||
        openedDirectoryStats.ino !== pathDirectoryStats.ino ||
        configuredDirectoryPath !== directory.path
      ) {
        throw new Error(`Config file changed while opening: ${configPath}`);
      }
      return fileFd;
    } catch (error) {
      fs.closeSync(fileFd);
      throw error;
    }
  } finally {
    fs.closeSync(directoryFd);
  }
}

function assertSafeConfigPath(configPath: string): void {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(configPath);
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }

  if (stats.isSymbolicLink()) {
    throw new Error(
      `Config file is a symlink: ${configPath}\n` +
      'For security, use a regular file. Set EDISCIPLINAS_CONFIG to point to the actual file.'
    );
  }
  if (!stats.isFile()) {
    throw new Error(`Config path is not a regular file: ${configPath}`);
  }
}

function readConfigFile(configPath: string): string | undefined {
  let fd: number;
  try {
    fd = openConfigFile(configPath, fs.constants.O_RDONLY);
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
  try {
    return fs.readFileSync(fd, 'utf-8');
  } finally {
    fs.closeSync(fd);
  }
}

function writeConfigFile(configPath: string, content: string): void {
  const configDir = path.dirname(configPath);
  const directory = openDirectoryNoFollow(configDir, false);
  const baseName = path.basename(configPath);
  const targetPath = path.join(directory.path, baseName);
  const tempPath = path.join(
    directory.path,
    `.${baseName}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );

  let fd: number | undefined;
  let tempCreated = false;
  try {
    assertSafeConfigPath(targetPath);

    fd = fs.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW_FLAG,
      0o600,
    );
    tempCreated = true;

    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, 0o600);
    }

    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    assertSafeConfigParents(configPath);
    assertSafeConfigPath(targetPath);

    if (fs.realpathSync.native(configDir) !== directory.path) {
      throw new Error(`Config directory changed while writing: ${configPath}`);
    }

    if (directory.fd !== undefined) {
      const openedDirStats = fs.fstatSync(directory.fd);
      const pathDirStats = fs.statSync(directory.path);
      if (openedDirStats.dev !== pathDirStats.dev || openedDirStats.ino !== pathDirStats.ino) {
        throw new Error(`Config directory changed while writing: ${configPath}`);
      }
    }

    fs.renameSync(tempPath, targetPath);
    tempCreated = false;
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors during cleanup
      }
    }
    if (tempCreated) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore unlink errors during cleanup
      }
    }
    throw error;
  } finally {
    if (directory.fd !== undefined) {
      fs.closeSync(directory.fd);
    }
  }
}

/**
 * Get the default config directory path (platform-aware).
 */
function getDefaultConfigDir(): string {
  const platform = process.platform;
  const home = os.homedir();

  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', CONFIG_DIR_NAME);
  }
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, CONFIG_DIR_NAME);
  }
  // Linux, WSL, and others: respect XDG_CONFIG_HOME
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(xdgConfig, CONFIG_DIR_NAME);
}

/**
 * Get the config file path.
 * EDISCIPLINAS_CONFIG env var overrides the default path when set.
 */
export function getConfigPath(): string {
  const explicit = process.env.EDISCIPLINAS_CONFIG;
  if (explicit) {
    return path.resolve(explicit);
  }
  return path.join(getDefaultConfigDir(), CONFIG_FILE_NAME);
}

function hasExplicitConfigPath(): boolean {
  return Boolean(process.env.EDISCIPLINAS_CONFIG);
}

/**
 * Load configuration from file.
 * Precedence: explicit EDISCIPLINAS_CONFIG path or the default platform path,
 * then EDISCIPLINAS_TOKEN/EDISCIPLINAS_BASE_URL when no config file exists.
 */
export function loadConfig(): Config {
  // 1. Try explicit config path or default platform path
  const configPath = getConfigPath();
  assertSafeConfigPath(configPath);

  const raw = readConfigFile(configPath);
  if (raw !== undefined) {
    // Check file permissions (should be 600) - meaningful on Unix only
    if (process.platform !== 'win32') {
      try {
        const stats = fs.lstatSync(configPath);
        const mode = (stats.mode & 0o777).toString(8);
        if (mode !== '600') {
          process.stderr.write(`Warning: Config file has permissions ${mode}, expected 600\n`);
        }
      } catch (error) {
        if (!isMissingPathError(error)) throw error;
      }
    }

    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      // The native message quotes the file, which may include part of the token
      throw new Error(`Config file is not valid JSON: ${configPath}`);
    }
    return parseConfig(data);
  }

  // 2. Fall back to env var token
  const envToken = process.env.EDISCIPLINAS_TOKEN;
  if (envToken) {
    const envConfig = {
      baseUrl: process.env.EDISCIPLINAS_BASE_URL || 'https://edisciplinas.usp.br',
      token: envToken,
    };
    return parseConfig(envConfig);
  }

  // 3. Nothing found
  throw new Error(
    `Configuration not found at ${configPath}\n` +
    'Run: npx edisciplinas-mcp setup'
  );
}

/**
 * Save configuration to file with secure permissions
 */
export function saveConfig(config: Partial<Config>): void {
  const configPath = getConfigPath();
  const configDir = path.dirname(configPath);
  assertSafeConfigPath(configPath);

  const directory = openDirectoryNoFollow(configDir, !hasExplicitConfigPath());
  if (directory.fd !== undefined) fs.closeSync(directory.fd);

  // Load existing config if any
  let existing: Record<string, unknown> = {};
  try {
    const raw = readConfigFile(configPath);
    if (raw !== undefined) existing = JSON.parse(raw);
  } catch {
    // Ignore parse errors
  }

  // Merge with new values
  const merged = { ...existing, ...config };
  const validated = parseConfig(merged);

  writeConfigFile(configPath, JSON.stringify(validated, null, 2));
}

/**
 * Check if configuration exists
 */
export function configExists(): boolean {
  // Also check env var fallback
  if (process.env.EDISCIPLINAS_TOKEN) return true;
  return fs.existsSync(getConfigPath());
}

/**
 * Get redacted config for diagnostics (NO token exposed)
 */
export function getRedactedConfig(): Record<string, unknown> {
  try {
    const config = loadConfig();
    return {
      baseUrl: redactConfigUrl(config.baseUrl),
      tokenConfigured: true,
      tokenValid: /^[a-z0-9]{32}$/i.test(config.token),
      timeout: config.timeout,
      rateLimit: config.rateLimit,
      maxFileDownloadBytes: config.maxFileDownloadBytes,
    };
  } catch {
    return { error: 'Configuration not found or invalid' };
  }
}
