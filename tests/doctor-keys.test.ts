import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { keysCheck } from '../src/cli/doctorCommand';

describe('cascade doctor: api keys', () => {
  it('lists where each key resolves, never a value', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-keys-'));
    const project = path.join(dir, 'project');
    fs.mkdirSync(project);
    const shared = path.join(dir, 'shared.env');
    fs.writeFileSync(shared, 'GOOGLE_API_KEY=secret-shared\nFAL_KEY=secret-fal\n');
    fs.writeFileSync(path.join(project, '.env'), 'FAL_KEY=secret-override\nCUSTOM_KEY=secret-custom\n');
    const check = keysCheck(project, { CASCADE_SHARED_ENV: shared, GEMINI_API_KEY: 'secret-env' });
    expect(check.ok).toBe(true);
    expect(check.detail).toContain('GOOGLE_API_KEY shared store');
    expect(check.detail).toContain('FAL_KEY project .env');
    expect(check.detail).toContain('CUSTOM_KEY project .env');
    expect(check.detail).toContain('GEMINI_API_KEY environment');
    expect(check.detail).toContain('GOOGLE_MAPS_API_KEY not set');
    expect(check.detail).not.toContain('secret');
  });

  it('treats the store\'s own project as the store, not an override', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-keys-'));
    fs.writeFileSync(path.join(dir, '.env'), 'FAL_KEY=x\n');
    expect(keysCheck(dir, { CASCADE_SHARED_ENV: path.join(dir, '.env') }).detail).toContain('FAL_KEY shared store');
  });
});
