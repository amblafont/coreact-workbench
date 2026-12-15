# Creating Dependencies on the Fly

When creating an artefact whose sort requires dependencies (such as an `Edge` requiring `source` and `target` vertices), you can create those dependencies **on the fly** directly from the Inspector. You do not need to cancel your draft, create the prerequisite artefacts first, and start over.

## What it does

When drafting a new artefact:

- Each dependency slot in the Inspector provides two actions:
  - **Pick {depKey}**: Select an existing artefact from the tree or canvas.
  - **+ New {expectedSort}**: Start creating the required dependency immediately.
- Clicking **+ New {expectedSort}** pushes the current draft onto a draft stack and opens a draft for the dependency sort in the same layer.
- A **breadcrumb** at the top of the Inspector shows the active hierarchy (e.g. `Edge.source › Vertex`).
- If the dependency sort has a default position attribute (like `Vertex`), the canvas position picker activates immediately so you can place it with a single click on the canvas.
- Validating the nested draft creates the dependency artefact in the drawing and automatically attaches it to the parent draft's dependency slot.
- Once attached, the parent draft resumes and automatically focuses on the next unfilled dependency slot.
- **Nesting is recursive**: if the dependency itself requires dependencies (e.g. creating an `Edge` dependency on the fly for a `Triangle`), you can create those nested dependencies on the fly as well.
- **Back / Cancel**: Clicking **Back** in a nested draft cancels only that nested draft and returns to the parent draft with all previously configured dependencies and attributes preserved.
- **Equality drafts**: For `Equality` drafts, once at least one element is present (which establishes the expected sort), a **+ New {Sort}** button appears to create additional equalized elements on the fly.

## Limitations

- **Duplication**: On-the-fly dependency creation is disabled when duplicating an artefact (`Duplicate {Sort}`), because duplicated dependencies are required to be provably equal to the original artefact's dependencies.
- **Initial Equality element**: An empty `Equality` draft cannot create a dependency on the fly until the first element is picked, because the sort of the equalized elements is not yet known.

## Tutorial: Create an Edge from an empty drawing

This tutorial walks through creating an `Edge` when no vertices exist yet:

1. Click **+** next to `Edge` in the left Artefacts panel. The Inspector opens with:
   - `source (Vertex)`: `[ Pick source ]` `[ + New Vertex ]`
   - `target (Vertex)`: `[ Pick target ]` `[ + New Vertex ]`
2. Click **+ New Vertex** next to `source`.
   - The breadcrumb displays `Edge.source › Vertex`.
   - The position picker activates automatically (crosshair cursor).
3. Click on the canvas where you want the source vertex located.
   - The vertex is created and attached to `source`.
   - The Inspector returns to the `Edge` draft, showing `✓` for `source`.
   - The `target` slot is now selected.
4. Click **+ New Vertex** next to `target`.
   - The breadcrumb displays `Edge.target › Vertex`.
5. Click on the canvas where you want the target vertex located.
   - The vertex is created and attached to `target`.
   - The Inspector returns to the `Edge` draft with both `source` and `target` satisfied.
6. Optionally enter a label or adjust edge attributes, then click **Validate**.
   - The new `Edge` is created between the two newly placed vertices.
