# Right-click to move a selected artefact

You can move a selected artefact by right-clicking on the canvas.

## Tutorial

1. Click an artefact on the canvas to select it. The selected artefact appears in the Inspector.
2. Right-click anywhere on the canvas. The selected artefact is moved to that point.
3. The coordinates are rounded to integers, the same way as a normal position pick.

## When it applies

- The shortcut only applies when the selected artefact's sort has **exactly one ordinary `position` field** (for example, a `Vertex`).
- Sorts with no position field, or with several position fields, are not moved and the normal browser context menu appears.
- Sorts with one ordinary `position` field plus a `relativePosition` field still qualify, because the shortcut only counts plain `position` attributes.

## Position picker interaction

If a position picker is already open (for example after clicking "Pick position" in the Inspector), right-click places that picked position just like a left-click.

## Undo and proof recording

The move is applied through the same path as editing a position field in the Inspector. It is undoable and recorded in the proof recorder as a data change.
