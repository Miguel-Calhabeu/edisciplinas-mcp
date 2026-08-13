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

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { z } from 'zod';

const ConfigSchema = z.object({
  baseUrl: z.string().url().default('https://edisciplinas.usp.br'),
  token: z.string().regex(/^[a-zA-Z0-9]{32}$/, 'Token must be 32 alphanumeric characters'),
  timeout: z.number().min(1000).max(120000).default(30000),
  rateLimit: z.number().min(100).max(10000).default(1000),
  maxFileDownloadBytes: z.number().min(1024).max(500 * 1024 * 1024).default(50 * 1024 * 1024),
});

export type Config = z.infer<typeof ConfigSchema>;

const CONFIG_DIR_NAME = 'edisciplinas';
const CONFIG_FILE_NAME = 'config.json';
const NO_FOLLOW_FLAG = process.platform === 'win32'
  ? 0
  : ((fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0);

function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function assertSafeConfigParents(configPath: string): void {
  let current = path.dirname(configPath);

  while (true) {
    try {
      const stats = fs.lstatSync(current);
      if (stats.isSymbolicLink()) {
        throw new Error(
          `Config directory is a symlink: ${current}\n` +
          'For security, use regular directories for the config path.'
        );
      }
      if (!stats.isDirectory()) {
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

function readConfigFile(configPath: string): string {
  const fd = fs.openSync(configPath, fs.constants.O_RDONLY | NO_FOLLOW_FLAG);
  try {
    return fs.readFileSync(fd, 'utf-8');
  } finally {
    fs.closeSync(fd);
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

/**
 * Load configuration from file.
 * Precedence: EDISCIPLINAS_CONFIG → default platform path → EDISCIPLINAS_TOKEN env var.
 */
export function loadConfig(): Config {
  // 1. Try explicit config path or default platform path
  const configPath = getConfigPath();
  assertSafeConfigParents(configPath);
  assertSafeConfigPath(configPath);

  if (fs.existsSync(configPath)) {
    // Check file permissions (should be 600) - meaningful on Unix only
    if (process.platform !== 'win32') {
      const stats = fs.statSync(configPath);
      const mode = (stats.mode & 0o777).toString(8);
      if (mode !== '600') {
        process.stderr.write(`Warning: Config file has permissions ${mode}, expected 600\n`);
      }
    }

    try {
      const raw = readConfigFile(configPath);
      const data = JSON.parse(raw);
      return ConfigSchema.parse(data);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const issues = error.issues.map(i => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
        throw new Error(`Invalid configuration:\n${issues}`);
      }
      throw error;
    }
  }

  // 2. Fall back to env var token
  const envToken = process.env.EDISCIPLINAS_TOKEN;
  if (envToken) {
    const envConfig = {
      baseUrl: process.env.EDISCIPLINAS_BASE_URL || 'https://edisciplinas.usp.br',
      token: envToken,
    };
    return ConfigSchema.parse(envConfig);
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
  assertSafeConfigParents(configPath);
  assertSafeConfigPath(configPath);

  // Create directory if it doesn't exist
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  assertSafeConfigParents(configPath);
  assertSafeConfigPath(configPath);

  // Load existing config if any
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      existing = JSON.parse(readConfigFile(configPath));
    } catch {
      // Ignore parse errors
    }
  }

  // Merge with new values
  const merged = { ...existing, ...config };
  const validated = ConfigSchema.parse(merged);

  // Write with restrictive permissions (no-op on Windows, documented)
  const fd = fs.openSync(
    configPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | NO_FOLLOW_FLAG,
    0o600,
  );
  try {
    fs.writeFileSync(fd, JSON.stringify(validated, null, 2), 'utf-8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, 0o600);
    }
  } finally {
    fs.closeSync(fd);
  }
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
      baseUrl: config.baseUrl,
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
