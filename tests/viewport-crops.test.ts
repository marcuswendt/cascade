import { describe, expect, it } from 'vitest';
import { gateFrame, readGate } from '../src/editor/viewport/cropGate';
import { readSettings } from '../src/editor/viewport/viewportControls';

describe('crop gate', () => {
  const rect = { x: 10, y: 20, width: 400, height: 300 };

  it('is the largest centred frame of its ratio', () => {
    expect(gateFrame(rect, 1)).toEqual({ x: 60, y: 20, width: 300, height: 300 });
    expect(gateFrame(rect, 2)).toEqual({ x: 10, y: 70, width: 400, height: 200 });
  });

  it('is remembered with the other settings, off by default and when unreadable', () => {
    expect(readSettings(null).gate).toBeNull();
    expect(readSettings('{"gate":"4:5"}').gate).toBe('4:5');
    for (const bad of ['{"gate":"4:0"}', '{"gate":7}', '{"gate":""}']) expect(readSettings(bad).gate).toBeNull();
    expect(readGate(' 3:2 ')).toBe('3:2');
  });
});
