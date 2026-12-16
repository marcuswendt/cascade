# Viewport hook

A node that draws its own picture (a ray-marcher, a shader, a 2D canvas) can
tell the Viewer what is in it. Export `viewport` from the node's module, beside
`definition` and `execute`:

```ts
import type { ViewportHook } from '@cascade/contracts';

export const viewport: ViewportHook = ({ props }) => ({
  objects: props.objects.map((o) => ({
    id: o.id, prop: 'objects', label: o.name, pivot: o.position,
    bounds: { center: o.position, radius: o.size },
    primitives: [{ kind: 'sphere', center: o.position, radius: o.size }],
    handles: {
      move: { list: 'objects', item: o.id, target: 'position' },
      scale: { list: 'objects', item: o.id, target: 'size', min: 0.01 },
    },
  })),
  grid: { size: 6, step: 0.5 }, axes: { length: 1.5 },
});
```

The Viewer calls it in the browser with the node's current props, so it must be
quick, synchronous and free of side effects. It works for project and embedded
nodes, in Studio and in `cascade export --studio`. The types, with every field,
are in `packages/contracts/src/viewport.ts`.

## Space and camera

World units, right-handed, y up. When the node has `yaw` and `pitch` props the
Viewer derives the camera from them (and `camDist`, `fov`, `zoom`, `offsetX`,
`offsetY`, `camera`): a turntable about the origin, with the offset as a shift of
the frame. Without them the picture is 2 units tall, centred, seen along -z. A
node with other conventions returns `camera`, and `frame(bounds, aspect)` for
the Frame key. Centre pivot needs the derived camera.

A node whose camera props measure something else says so in `rig`:
`orthoHeight` is the world units across the picture's height at zoom 1 in a
parallel view (default 2), and `panHeight` the pan units across it in every view.

## Objects

- `primitives`: `line`, `circle`, `sphere`, `point`, `label`. The far half of a
  circle or sphere draws fainter. `guides` takes the same for things that
  belong to no object.
- `bounds` (a sphere or a box) is what a click tests and Frame fits. Without it
  the primitives' extent is used. `hitTest(ray)` replaces the click test.
- Use the list item's own `id` as the object id and name the list in `prop`:
  the selection is then shared with the object list editor.

## Handles

`target` is one prop name per axis (`['x', 'y', null]`; null has no handle), or a
single name: an `[x, y, z]` value, or for scale one number. With `list` and
`item`, names are dotted paths inside that item of a JSON list
(`'transform.position'`, `'position.0'`), held as a list or as JSON text.

- Move runs along world axes; the centre square moves in the view plane.
- Rotate reads Euler degrees applied x, then y, then z. Each ring writes one angle.
- Scale runs along the object's own axes; the centre square scales evenly.
- `unit` converts: world units or degrees per unit of the value (`57.29578` for
  radians, `[1, -1, 1]` for a y that points down). `min` and `max` clamp.
- `rotation` gives one handle its own axes, in Euler degrees, where they are not
  the object's: a scale along the world axes, say.
- `write` takes the place of `target` when the props hold the value another way.
  It gets the new position, rotation or scale and returns the props to set. For a
  node that stores a direction and a distance:
  `write: ([x, y]) => ({ angle: (Math.atan2(y, x) * 180) / Math.PI, distance: Math.hypot(x, y) })`.

A drag is one undo step. Esc during a drag puts the values back.

## Other nodes

The last node of a chain can describe, and edit, what the nodes before it own.
`inputs` holds one entry per connected input port: `nodeId`, `module`, `props`
and that node's own `inputs`. Subnets are seen through, a bypassed node has
`bypassed: true`, and a wire that closes a loop is left out. The hook runs again
when any node upstream changes, but only if it reads `inputs`.

`node` on an object, a handle, `rig` or `refine` names the node it is about:

```ts
export const viewport: ViewportHook = ({ inputs: { form, camera } }) => form && camera ? {
  rig: { node: camera.nodeId },
  objects: [{ id: 'form', node: form.nodeId, pivot: form.props.position, handles: { move: { target: 'position' } } }],
} : null;
```

- Left out, it is the viewed node; a handle first takes its object's node.
- `write` and `frame` may return a list of `{ node, name, value }` to set props
  on several nodes. The drag is still one undo step, and Esc restores them all.
- With `rig.node`, `camera` comes from that node and orbits, Frame, bookmarks,
  the lock and crops belong to it. The hook may be called twice in a row, the
  first time with the viewed node's camera.
- Object ids must be unique in the scene, whichever nodes they are on.

## Keys

| Key | Does |
| --- | --- |
| Click | Select the object; on nothing, deselect |
| Esc | Deselect |
| W | Overlay: off, while moving, always |
| T / R / E / Q | Move, rotate, scale handles, or none |
| F | Frame the selected object, or everything |
| G | Centre it and orbit about it, until Home |
| I | HUD: camera values and navigation hints |

## Gate, HUD and crops

**Gate** dims the picture outside the largest centred frame of a ratio. It is
paint over the Viewer: no node value changes and no export has it. **HUD** is off
by default and lets pointer input through. Both are kept in the browser.

**Crops** saves the camera props and the gate under a name, beside the node's
1-9 bookmarks in the browser. Saving under a used name replaces it. Applying one
is one undo step for the camera; undo leaves the gate alone. A locked camera
refuses it. It needs `yaw` and `pitch` props. A graph can declare crops with
[`editor.crops`](EDITOR_EXPORT.md); those cannot be renamed or deleted.

## Fill

A node with number `width` and `height` props and a camera in its own props
(`yaw` and `pitch`) gets **Fill** and **Original** at the Viewer's top left.
Original shows the frame as it renders, letterboxed. Fill cooks the same camera
at the panel's shape as overscan and draws the output frame over it, the
outside dimmed; with a Gate, the Gate's frame inside it. Fill assumes the camera
props frame the picture's height (a vertical fov, a view span over the height):
a wider panel only adds width, a taller one divides `zoom` or widens an orbit's
`fov` by the same factor, and a node with neither letterboxes above and below.
The cook is at the panel's device pixels, never more than the frame's own
density, half that while the camera or panel moves, refined after 250 ms at
rest. The size and camera values are cook substitutes, like refine's: never
stored, put back for a save, refused during an export, so renders and exports
stay at `width` x `height`. Fill is the default in Editor mode, Original in
Studio; a click keeps the choice in the browser. A camera on another node (a
hook's `rig.node`) is not Fill's.

## Progressive refine

A slow node can name one number prop to cook at a cheaper value while the camera
or a handle moves:

```ts
refine: { prop: 'steps', moving: 24, levels: [64], idle: 250 }
```

After `idle` milliseconds without movement (default 250) it steps through
`levels`, each once the one before has cooked, and ends at the prop's own value.
Levels not between `moving` and that value are skipped. The cheaper values are
never stored: no undo entry, and nothing in a save. A save or a project panel's
`cook()` puts the own value back first, so a panel that exports calls `cook()`
before it reads an output.

## Trackpad

**Trackpad** in the camera bar says what wheel events are, and is kept in the
browser. On: a two-finger swipe orbits, shift-swipe pans, pinch dollies. Off: the
wheel dollies. Auto, the default, tells the two apart from the events; a browser
does not report the device, so a mouse that scrolls in small steps may need Off.

## Drag buttons

Three small buttons in the Viewer's bottom right corner orbit, pan and dolly while
dragged, for a pen, a finger or a one-button mouse. They are the same gestures as
dragging the picture: one undo each, and a locked camera ignores them.

## Focus

Keys work when the Viewer has focus, and anywhere in Editor mode. They do
nothing in a text field, and a shortcut declared in `editor.shortcuts` wins.
Wire only, Grid and Axes are buttons in the bar; Grid and Axes show when the hook
declares them. These choices are kept in the browser, not in the graph. A locked
camera ignores F and G.
