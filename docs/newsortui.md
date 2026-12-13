# New sort from root layer

This feature creates a new sort from the current drawing’s **root layer**. It is intended for quickly capturing a drawn pattern (for example, a triangle) as a reusable sort signature, without writing a drawing implementation.

## What it does

When you click **`+ sort from root`** in the Artefacts panel, Coreact:

- Looks only at artefacts in the **root layer** of the current drawing.
- Uses only **top-level** non-`Equality` artefacts as dependencies of the new sort.
  - An artefact is considered top-level when it is not used as a dependency of another root-layer candidate artefact.
- Uses each selected artefact’s **label** as the dependency key (sanitized/uniquified as needed).
- Uses each selected artefact’s sort as the dependency sort.
- Adds **equations** to enforce the drawn shape, inferred from shared dependency paths among the selected top-level artefacts.
  - Equations already implied by the dependency sorts' own equations (or by a kept non-leaf equation) are omitted, so the generated signature is not padded with redundant equalities.
- Also takes root-layer **Equality artefacts** into account as additional dependency equalities (when they can be expressed as sort dependency-path equations).
- Creates the sort with **no data attributes** and **no drawing implementation**.

The new sort is added to the currently selected algebraic structure.

## Preconditions

- An algebraic structure is selected.
- The pattern you want to capture is on the **root layer**.
- Top-level artefacts have meaningful labels (recommended), since labels become dependency keys.

## Tutorial: create a `Triangle` sort

This example assumes a structure with `Vertex` and `Edge` sorts, where an `Edge` depends on `source` and `target` vertices.

1. **Select the structure** you want to extend (structure selector in the left panel).

2. **Draw the pattern in the root layer**:
   - Create three vertices labeled `v0`, `v1`, `v2`.
   - Create three edges forming a triangle, for example:
     - `e1`: `v0 -> v1`
     - `e2`: `v1 -> v2`
     - `e3`: `v0 -> v2`
   - Make sure these artefacts are on the root layer.

3. **Click `+ sort from root`** in the Artefacts panel.

4. **Enter a sort name** when prompted, for example `Triangle`.

5. **Result**: a new sort is added to the selected structure with:
   - Dependencies based on the top-level artefacts only (the three edges):
     - `e1: Edge`
     - `e2: Edge`
     - `e3: Edge`
   - No vertex dependencies (vertices are not top-level here; they are reached through the edges).
   - Equations inferred from shared vertex paths, for example:
     - `e1.source = e3.source`
     - `e1.target = e2.source`
     - `e2.target = e3.target`
   - No drawing implementation.

## Notes

- **Root layer only:** artefacts outside the root layer are ignored.
- **Top-level only:** only root-layer artefacts not depended on by other root-layer candidates become sort dependencies.
- **Labels matter:** dependency keys are inferred from artefact labels. Use short, unique labels.
- **Equality artefacts:** root-layer `Equality` artefacts are not added as dependencies, but they can contribute extra equations when they equate artefacts reachable through dependency paths.
- **No drawing implementation:** the generated sort is structural. Add a draw function later via the normal sort/HRX workflow if you need custom rendering.
- **Validation:** the usual sort/structure validation applies (unique name, valid dependency references, valid equations).
- **Equation format:** see [`docs/depequation.md`](./depequation.md) for dependency-path equation syntax/semantics (including non-leaf endpoints).
