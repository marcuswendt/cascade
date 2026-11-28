import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';

/**
 * cascade.gen.Blender skips the render when its frames exist and the script,
 * settings and .blend are the same as when they were rendered. A fake `blender`
 * (a shell script that writes the frame and counts the call) stands in.
 */

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-blender-skip-'));
  roots.push(root);
  const calls = path.join(root, 'calls.log');
  const fake = path.join(root, 'fake-blender.sh');
  fs.writeFileSync(fake, `#!/bin/sh
echo run >> "${calls}"
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; fi
  shift
done
mkdir -p "$(dirname "$out")"
printf x > "$(echo "$out" | sed 's/####/0001/').exr"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'blender-skip', libraries: ['gen'], commands: { blender: fake } }));
  const file = path.join(root, 'index.cascade');
  const count = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0);
  const cook = async (code: string) => {
    const doc = { version: '0.2', nodes: [{ id: 'b', module: 'cascade.gen.Blender', props: { code, name: 'cube', format: 'OPEN_EXR' } }], connections: [] };
    fs.writeFileSync(file, JSON.stringify(doc));
    return cookNode(file, doc, 'b');
  };
  return { cook, count, root };
}

describe('cascade.gen.Blender skips a render that is already on disk', () => {
  it('renders once, skips the same script, renders again when the script changes or a frame is gone', async () => {
    const { cook, count, root } = project();
    const first = await cook('print(1)');
    expect(count()).toBe(1);
    expect(first.outputs.get('path')).toBe('.cascade-cache/gen/blender/cube_0001.exr');
    await cook('print(1)');
    expect(count()).toBe(1);
    await cook('print(2)');
    expect(count()).toBe(2);
    fs.rmSync(path.join(root, '.cascade-cache/gen/blender/cube_0001.exr'));
    await cook('print(2)');
    expect(count()).toBe(3);
  }, 60_000);
});
