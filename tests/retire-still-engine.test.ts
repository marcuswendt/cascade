/**
 * Engine gaps closed for retiring the commons still-pipeline nodes (lane D2,
 * 27 Nov): alias `ports`, and Crop `units` and `rotate`. Video frames for
 * sheets are tested in tests/video-frames.test.ts.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { aliasTable, applyAliases } from '../packages/runtime/src/aliases';
import { cropPlanar } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar } from '../packages/runtime/src/builtins/image/planar.js';
import { validateNodeDefinition } from '../packages/contracts/src/index';

describe('alias ports', () => {
  const table = aliasTable([], { 'project.old': { module: 'cascade.image.New', ports: { pic: 'image', pics: 'images' } } });
  const nodes = [{ id: 'o', module: 'project.old' }, { id: 'k', module: 'cascade.image.Keep' }];

  it('rewires tuple and object connections on the aliased node only, and leaves ports it does not name', () => {
    const tuple = applyAliases({ nodes, connections: [[['k', 0, 'image'], ['o', 0, 'pics']], [['o', 0, 'pic'], ['k', 0, 'image']], [['o', 0, 'other'], ['k', 0, 'image']]] }, table);
    expect(tuple.document.connections).toEqual([[['k', 0, 'image'], ['o', 0, 'images']], [['o', 0, 'image'], ['k', 0, 'image']], [['o', 0, 'other'], ['k', 0, 'image']]]);
    const object = applyAliases({ nodes, connections: [{ source: { nodeId: 'o', outputName: 'pic' }, target: { nodeId: 'k', inputName: 'pic' } }] }, table);
    expect(object.document.connections[0]).toEqual({ source: { nodeId: 'o', outputName: 'image' }, target: { nodeId: 'k', inputName: 'pic' } });
  });

  it('composes ports along a chain and validates the field in a definition', () => {
    const chain = aliasTable([], { a: { module: 'b', ports: { x: 'y' } }, b: { module: 'c', ports: { y: 'z' } } });
    const { document } = applyAliases({ nodes: [{ id: 'n', module: 'a' }, { id: 'm', module: 'c' }], connections: [[['n', 0, 'x'], ['m', 0, 'in']]] }, chain);
    expect(document.connections[0][0]).toEqual(['n', 0, 'z']);
    const bad = validateNodeDefinition({ apiVersion: 1, runsOn: 'server', label: 'X', description: 'x', category: 'adjust', tags: ['x'], replaces: [{ module: 'old', ports: { a: '' } }], props: {} } as never);
    expect(JSON.stringify(bad)).toContain('ports must map');
  });
});

describe('Crop units and rotate', () => {
  function ramp(width: number, height: number): Planar {
    const image = Planar.rgba(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = y * width + x;
      image.channels[0]![at] = x / (width - 1);
      image.channels[1]![at] = y / (height - 1);
      image.channels[2]![at] = 0.5;
      image.channels[3]![at] = 1;
    }
    return image;
  }
  const base = { mode: 'rect', rect: [0, 0, 1, 1], size: [1, 1], focus: [0.5, 0.5] };

  it('reads rect as fractions of the size, the same cut as pixels', () => {
    const image = ramp(40, 20);
    const byFraction = cropPlanar(image, { ...base, units: 'fraction', rect: [0.25, 0.5, 0.5, 0.5] });
    const byPixels = cropPlanar(image, { ...base, rect: [10, 10, 20, 10] });
    expect([byFraction.width, byFraction.height]).toEqual([20, 10]);
    expect([...byFraction.channels[0]!]).toEqual([...byPixels.channels[0]!]);
  });

  it('straightens about the centre, mirrors the corners it exposes, and matches the golden', async () => {
    const image = ramp(32, 32);
    const same = cropPlanar(image, { ...base, rect: [0, 0, 32, 32], rotate: 0 });
    expect([...same.channels[0]!]).toEqual([...image.channels[0]!]);
    const turned = cropPlanar(image, { ...base, rect: [0, 0, 32, 32], rotate: 10 });
    const { data, info } = await sharp(Buffer.from(turned.toPixels().data), { raw: { width: 32, height: 32, channels: 4 } }).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([32, 32]);
    const golden = path.join(import.meta.dirname, 'fixtures/image-golden/crop-rotate-10.png');
    if (!fs.existsSync(golden)) await sharp(data, { raw: { width: 32, height: 32, channels: 4 } }).png().toFile(golden);
    const expected = await sharp(golden).ensureAlpha().raw().toBuffer();
    expect(Buffer.from(data).equals(expected)).toBe(true);
    // The centre does not move; the middle of the left edge changes with the turn.
    const centre = (32 * 16 + 16) * 4;
    expect(Math.abs(data[centre]! - 0.5 * 255)).toBeLessThan(10);
    expect(data[(32 * 16) * 4]).not.toBe(0);
  });
});
