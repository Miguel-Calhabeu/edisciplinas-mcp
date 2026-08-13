/**
 * Configuration loader for E-Disciplinas MCP
 *
 * Handles secure token storage and configuration management.
 * Token is never exposed in logs, diagnostics, or model output.
 * Never accepts passwords. One secure token storage path.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { z } from 'zod';

const ConfigSchema = z.object({
  baseUrl: z.string().url().default('https://edisciplinas.usp.br'),
  token: z.string().min(1, 'Token is required'),
  timeout: z.number().min(1000).max(120000).default(30000),
  connectTimeout: z.number().min(1000).max(60000).default(10000),
  rateLimit: z.number().min(100).max(10000).default(1000),
  maxFileDownloadBytes: z.number().min(1024).max(500 * 1024 * 1024).default(50 * 1024 * 1024),
});

export type Config = z.infer<typeof ConfigSchema>;

const CONFIG_DIR_NAME = 'edisciplinas';
const CONFIG_FILE_NAME = 'config.json';

/**
 * Get the default config directory path
 */
function getConfigDir(): string {
  const platform = process.platform;
  const home = os.homedir();

  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', CONFIG_DIR_NAME);
  }
  // Linux and others
  return path.join(home, '.config', CONFIG_DIR_NAME);
}

/**
 * Get the config file path
 */
export function getConfigPath(): string {
  return path.join(getConfigDir(), CONFIG_FILE_NAME);
}

/**
 * Load configuration from file
 */
export function loadConfig(): Config {
  const configPath = getConfigPath();

  if (!fs.existsSync(configPath)) {
    throw new Error(
      `Configuration not found at ${configPath}\n` +
      'Run: npx edisciplinas-mcp setup'
    );
  }

  // Check file permissions (should be 600)
  const stats = fs.statSync(configPath);
  const mode = (stats.mode & 0o777).toString(8);
  if (mode !== '600') {
    process.stderr.write(`Warning: Config file has permissions ${mode}, expected 600\n`);
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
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

/**
 * Save configuration to file with secure permissions
 */
export function saveConfig(config: Partial<Config>): void {
  const configPath = getConfigPath();
  const configDir = path.dirname(configPath);

  // Create directory if it doesn't exist
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }

  // Load existing config if any
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch {
      // Ignore parse errors
    }
  }

  // Merge with new values
  const merged = { ...existing, ...config };
  const validated = ConfigSchema.parse(merged);

  // Write with restrictive permissions
  fs.writeFileSync(configPath, JSON.stringify(validated, null, 2), {
    mode: 0o600,
    flag: 'w',
  });
}

/**
 * Check if configuration exists
 */
export function configExists(): boolean {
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
      tokenValid: /^[a-f0-9]{32}$/i.test(config.token),
      timeout: config.timeout,
      connectTimeout: config.connectTimeout,
      rateLimit: config.rateLimit,
      maxFileDownloadBytes: config.maxFileDownloadBytes,
    };
  } catch {
    return { error: 'Configuration not found or invalid' };
  }
}
