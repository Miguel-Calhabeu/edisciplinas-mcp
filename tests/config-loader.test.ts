import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { saveConfig } from '../src/config/loader.js';

describe('Configuration storage', () => {
  let tempDir: string;
  const previousConfigPath = process.env.EDISCIPLINAS_CONFIG;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-config-test-'));
    process.env.EDISCIPLINAS_CONFIG = path.join(tempDir, 'config.json');
  });

  afterEach(() => {
    if (previousConfigPath === undefined) {
      delete process.env.EDISCIPLINAS_CONFIG;
    } else {
      process.env.EDISCIPLINAS_CONFIG = previousConfigPath;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('does not write through an override symlink', () => {
    if (process.platform === 'win32') return;

    const targetPath = path.join(tempDir, 'target.json');
    const configPath = process.env.EDISCIPLINAS_CONFIG as string;
    const original = JSON.stringify({
      baseUrl: 'https://edisciplinas.usp.br',
      token: 'original-token',
    });
    fs.writeFileSync(targetPath, original);
    fs.symlinkSync(targetPath, configPath);

    expect(() => saveConfig({ token: 'replacement-token' })).toThrow(/symlink/);
    expect(fs.readFileSync(targetPath, 'utf-8')).toBe(original);
  });

  it('restores restrictive permissions on an existing Unix config', () => {
    if (process.platform === 'win32') return;

    const configPath = process.env.EDISCIPLINAS_CONFIG as string;
    fs.writeFileSync(configPath, JSON.stringify({
      baseUrl: 'https://edisciplinas.usp.br',
      token: 'original-token',
    }), { mode: 0o644 });
    fs.chmodSync(configPath, 0o644);

    saveConfig({ token: 'replacement-token' });

    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });
});
