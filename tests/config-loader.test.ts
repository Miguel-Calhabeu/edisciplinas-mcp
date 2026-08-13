import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, saveConfig } from '../src/config/loader.js';

describe('Configuration storage', () => {
  let tempDir: string;
  const previousConfigPath = process.env.EDISCIPLINAS_CONFIG;
  const previousToken = process.env.EDISCIPLINAS_TOKEN;
  const previousBaseUrl = process.env.EDISCIPLINAS_BASE_URL;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(process.cwd(), '.edisc-config-test-'));
    process.env.EDISCIPLINAS_CONFIG = path.join(tempDir, 'config.json');
  });

  afterEach(() => {
    if (previousConfigPath === undefined) {
      delete process.env.EDISCIPLINAS_CONFIG;
    } else {
      process.env.EDISCIPLINAS_CONFIG = previousConfigPath;
    }
    if (previousToken === undefined) {
      delete process.env.EDISCIPLINAS_TOKEN;
    } else {
      process.env.EDISCIPLINAS_TOKEN = previousToken;
    }
    if (previousBaseUrl === undefined) {
      delete process.env.EDISCIPLINAS_BASE_URL;
    } else {
      process.env.EDISCIPLINAS_BASE_URL = previousBaseUrl;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('does not write through an override symlink', () => {
    if (process.platform === 'win32') return;

    const targetPath = path.join(tempDir, 'target.json');
    const configPath = process.env.EDISCIPLINAS_CONFIG as string;
    const original = JSON.stringify({
      baseUrl: 'https://edisciplinas.usp.br',
      token: 'a'.repeat(32),
    });
    fs.writeFileSync(targetPath, original);
    fs.symlinkSync(targetPath, configPath);

    expect(() => saveConfig({ token: 'b'.repeat(32) })).toThrow(/symlink/);
    expect(fs.readFileSync(targetPath, 'utf-8')).toBe(original);
  });

  it('does not write through a symlinked config parent', () => {
    if (process.platform === 'win32') return;

    const targetDir = path.join(tempDir, 'target');
    const linkedDir = path.join(tempDir, 'linked');
    const configPath = path.join(linkedDir, 'config.json');
    fs.mkdirSync(targetDir);
    fs.symlinkSync(targetDir, linkedDir, 'dir');
    process.env.EDISCIPLINAS_CONFIG = configPath;

    expect(() => saveConfig({ token: 'b'.repeat(32) })).toThrow(/symlink/);
    expect(fs.existsSync(path.join(targetDir, 'config.json'))).toBe(false);
  });

  it('does not create descendants through a symlinked config parent', () => {
    if (process.platform === 'win32') return;

    const targetDir = path.join(tempDir, 'target');
    const linkedDir = path.join(tempDir, 'linked');
    const configPath = path.join(linkedDir, 'new', 'config.json');
    fs.mkdirSync(targetDir);
    fs.symlinkSync(targetDir, linkedDir, 'dir');
    process.env.EDISCIPLINAS_CONFIG = configPath;

    expect(() => saveConfig({ token: 'b'.repeat(32) })).toThrow(/symlink/);
    expect(fs.existsSync(path.join(targetDir, 'new'))).toBe(false);
  });

  it('fails closed instead of creating missing explicit config parents', () => {
    const missingDir = path.join(tempDir, 'missing');
    process.env.EDISCIPLINAS_CONFIG = path.join(missingDir, 'config.json');

    expect(() => saveConfig({ token: 'b'.repeat(32) })).toThrow(/ENOENT|no such file/i);
    expect(fs.existsSync(missingDir)).toBe(false);
  });

  it('restores restrictive permissions on an existing Unix config', () => {
    if (process.platform === 'win32') return;

    const configPath = process.env.EDISCIPLINAS_CONFIG as string;
    fs.writeFileSync(configPath, JSON.stringify({
      baseUrl: 'https://edisciplinas.usp.br',
      token: 'a'.repeat(32),
    }), { mode: 0o644 });
    fs.chmodSync(configPath, 0o644);

    saveConfig({ token: 'b'.repeat(32) });

    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('hardens an existing Unix config directory', () => {
    if (process.platform === 'win32') return;

    const configDir = path.dirname(process.env.EDISCIPLINAS_CONFIG as string);
    fs.chmodSync(configDir, 0o755);

    saveConfig({ token: 'a'.repeat(32) });

    expect(fs.statSync(configDir).mode & 0o777).toBe(0o700);
  });

  it('updates an existing configuration', () => {
    saveConfig({ token: 'a'.repeat(32) });
    saveConfig({ token: 'b'.repeat(32) });

    expect(loadConfig().token).toBe('b'.repeat(32));
  });

  it('rejects malformed environment tokens at the config boundary', () => {
    process.env.EDISCIPLINAS_CONFIG = path.join(tempDir, 'missing.json');
    process.env.EDISCIPLINAS_TOKEN = 'too-short';

    expect(() => loadConfig()).toThrow(/32 alphanumeric characters/);
  });

  it('rejects insecure environment base URLs at the config boundary', () => {
    process.env.EDISCIPLINAS_CONFIG = path.join(tempDir, 'missing.json');
    process.env.EDISCIPLINAS_TOKEN = 'a'.repeat(32);
    process.env.EDISCIPLINAS_BASE_URL = 'http://edisciplinas.usp.br';

    expect(() => loadConfig()).toThrow(/HTTPS/);
  });

  it('rejects credential-bearing environment base URLs', () => {
    process.env.EDISCIPLINAS_CONFIG = path.join(tempDir, 'missing.json');
    process.env.EDISCIPLINAS_TOKEN = 'a'.repeat(32);
    process.env.EDISCIPLINAS_BASE_URL = ['https://user', ':password@edisciplinas.usp.br'].join('');

    expect(() => loadConfig()).toThrow(/credentials/);
  });
});
