# Canvas artefact selection

You can select artefacts directly on the canvas, not only from the artefacts tree.

## Select / deselect

- **Click** an artefact shape on the canvas to inspect it (the same as clicking its header in the artefacts tree). Click it again to deselect.
- Selection highlights the chosen artefact and its dependencies; other artefacts are dimmed.
- The Inspector panel shows the selected artefact.

## Hover preview

- **Hover** an artefact shape to preview it: it and its dependencies stay fully visible while the rest of the canvas dims, matching the tree hover behavior.
- Moving the pointer off the shape clears the preview.

## Interaction with modes

Canvas clicks reuse the same selection logic as the tree, so they respect the active mode:

- **Rule filter picking**: clicking a canvas artefact toggles it in the rule filter selection (it does not inspect it).
- **Merge mode** / equality merge / equality extend: clicking a canvas artefact picks it for that operation.
- **Dependency / position picking** (while creating or editing an artefact): clicking the canvas records the picked position as before; artefact-click selection is suppressed so position picking keeps working.

## Notes

- Hover preview is visual only; it does not change the inspected selection.
- Right-click move and the position-picker crosshair continue to work as before.
