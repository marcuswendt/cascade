# Editor lists and saved versions

`editor.lists` lets Editor mode edit a JSON array item by item. The array lives
in a text prop of a node. The panel shows it as rows plus one form for the
selected item, and the graph only ever sees the text. The types and checks are
in `packages/contracts/src/editorLists.ts`.

## Declare a list

A node `pulse` with a text prop `objects`:

```json
"editor": {
  "id": "pulse",
  "parameters": [{ "id": "density", "node": "pulse", "prop": "density", "min": 0, "max": 1 }],
  "lists": [{
    "id": "objects",
    "label": "Objects",
    "node": "pulse",
    "prop": "objects",
    "labelField": "name",
    "max": 8,
    "fields": [
      { "key": "name", "control": "text", "default": "Object" },
      { "key": "shape", "control": "select", "options": ["sphere", "box"] },
      { "key": "pos", "label": "Position", "control": "vector", "min": -2, "max": 2, "step": 0.01 }
    ],
    "fixed": [{ "id": "ground", "label": "Ground", "parameters": ["density"] }]
  }],
  "shortcuts": [{ "key": "X", "param": "objects", "field": "shape", "cycle": 1 }]
}
```

| Key | Meaning |
| --- | --- |
| `id` | Required. Presets, shortcuts and copied JSON name the list by it. |
| `node`, `prop` | Required. The text prop that holds the array. |
| `label` | Heading. Defaults to `id`. |
| `fields` | Required. The fields of each item, below. |
| `idField` | Item key that identifies an item. Defaults to `id`. If set, it must name a declared field. |
| `labelField` | Field the rows show and rename. Defaults to `idField`. |
| `showField` | A `toggle` field that shows or hides the item. It adds a checkbox to each row. |
| `defaults` | Values a new item starts with, over the fields' own defaults. |
| `min`, `max` | Fewest and most items. `min` defaults to 0. |
| `fixed` | Entries listed beside the items, below. |

Rows can be added, duplicated, renamed, deleted and reordered, by dragging or
with Alt+Up and Alt+Down. Each action is one undo step.

### Fields

`control` is `number`, `int`, `select`, `color`, `toggle`, `text` or `vector`.

- `min`, `max` and `step` apply to a number, or to each component of a vector.
  Edited values are clamped to the range.
- `options` is required for a `select`. Its values are text.
- `length` is the size of a `vector`, 2 or 3. It defaults to 3.
- `default` is the value before anyone edits the field.
- `visibleWhen` works as on a published parameter, with `param` naming another
  field of the same item.
- `inherits` names a published parameter that applies while the item holds null
  or nothing here. The field is drawn dimmed with that value until someone edits
  it, and its reset writes the default back. The node must read null as unset.

A published parameter can depend on how many items a list holds: its
`visibleWhen` names the list's id as `param`, as in
`{ "param": "objects", "equals": 0 }`.

### Fixed entries

A `fixed` entry, such as Ground, is not in the array. Picking it shows the
published parameters named in its `parameters`. It needs an `id`, a `label` and
`parameters`, and the selection holds it as `fixed:<id>`.

A fixed entry, like an entry of `editor.objects`, takes `visibleWhen`: while the
rule fails at the published values it is not listed. `param` names a published
parameter, or a list by its id for its item count.

### Scene

While an item, a fixed entry or an object is picked, the panel shows only its
rows. **Scene**, first in the outliner or the objects strip, brings the scene's
groups back; so does Esc in the panel, unless a field is being typed in. A
picked entry that its rule hides, or that is deleted, also goes back to Scene.
Do not label an entry Scene yourself. A fixed entry's rows keep their group and
subgroup headings, which start open whatever `collapsed` says.

## Presets: keep or replace

A preset sets a list when its `values` has the list's id. If a preset does not
set a list that holds items, the panel asks first:

- **Keep** leaves the items as they are.
- **Replace** empties the list, even one with a `min`.
- **Cancel** does not apply the preset.

A preset that names the list in its `keep` does not ask, and the items stay.
Text that does not parse as a list is never asked about and stays as it is.

## Copy and apply JSON

**Copy parameters** copies one JSON object with every published value by
parameter id and every list, as an array, by list id. Where a list and a
parameter share an id, the key is the list's.

**Apply JSON** takes the same shape as one undo step. One value that does not
fit, or a list that is not an array of objects, refuses the whole paste. Ids it
does not mention stay as they are, and unknown ids are skipped with a warning.

## Shortcuts on the selected item

A shortcut with `field` and `cycle` moves a `select` field of the selected item
that many options along, wrapping and skipping disabled options. `param` names
the list. With no item of that list selected, `param` is read as a published
parameter id, and nothing happens if there is none. To cycle a parameter with
another id in that case, name the list in `list` and the parameter in `param`:
`{ "key": "Mod+ArrowDown", "list": "objects", "field": "palette", "param": "palette", "cycle": 1 }`.

## Saved versions: reorder, rename, delete

`editor.storage` adds the Versions list (see
[EDITOR_EXPORT.md](EDITOR_EXPORT.md)).

- **Reorder**: drag a row, or press Alt+Up or Alt+Down on it. The order is
  saved. Versions saved after a reorder are not in it yet, so they list after
  the ordered ones, newest first. Before any reorder the whole list is newest
  first.
- **Rename**: the Rename button or F2. Enter or leaving the field saves the
  name, and Escape cancels. A blank name removes it, and the row shows the date
  again.
- **Delete**: click Delete, then Delete? to confirm. The version's children take
  its parent, or become roots when it had none, and keep their own line. A line
  with no versions left is gone. If the deleted version was the current one, the
  next save continues from its parent. Delete cannot be undone.

A storage adapter offers these through `label`, `move` and `remove`. `move` and
`remove` are optional, and the panel disables what an adapter lacks. The `local`
adapter keeps the order in the browser under `cascade.editor-order.<namespace>`.
