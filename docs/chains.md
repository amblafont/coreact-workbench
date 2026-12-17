# Chain Sorts

Chain sorts represent composable sequences (paths) of content-sort artefacts between extremal endpoints. A chain sort is declared with a nested `chain` configuration specifying its content sort and the left/right dependency keys on that content sort.

## Declaration Syntax

A chain sort declaration contains **only** `name` and `chain`:

```json
{
  "name": "category",
  "sorts": [
    {
      "name": "Vertex",
      "data": { "position": "position" },
      "deps": {}
    },
    {
      "name": "Edge",
      "deps": { "source": "Vertex", "target": "Vertex" }
    },
    {
      "name": "Path",
      "chain": {
        "content": "Edge",
        "left": "source",
        "right": "target"
      }
    },
    {
      "name": "PathTriangle",
      "deps": { "f": "Path", "g": "Path", "h": "Path" },
      "equations": [
        "f.left = h.left",
        "f.right = g.left",
        "g.right = h.right"
      ]
    }
  ]
}
```

### Validation Rules
- **No extra fields**: `deps`, `equations`, `data`, and `copyOf` are forbidden alongside `chain`.
- **Extremal sort deduction**: The extremal sort is not explicitly declared; it is deduced from the content sort's left and right dependencies (`content[left]` and `content[right]`).
- Both dependencies must resolve to the same sort (the extremal sort); otherwise declaration fails.
- The materialized chain sort gets two derived dependencies: `left` and `right` of the extremal sort, with empty equations (`[]`).
- **No equalities**: Chain sorts cannot declare equations, and `Equality` artefacts involving chain artefacts or chain paths are rejected at all creation points.

## Artefact and Path Semantics

### Chain Artefacts
- When created as a standalone artefact (for example, in a rule conclusion), an artefact of a chain sort defaults to `data.label = "..."` unless an explicit label is provided.
- Its dependencies are its `left` and `right` extremal endpoints.
- **Drawing**: A chain artefact is drawn as one artefact of the content sort. Its `left` and `right` endpoints are mapped to the content sort's left and right dependency keys (e.g. `source` and `target`), content sort slider defaults (such as `bend`) are filled in, and the chain artefact's label (defaulting to `"..."`) is passed to the content sort's draw implementation. When the content sort has a drawing implementation, the chain sort does not appear as an implementation-less structural sort in the canvas header.

### Chain-Typed Dependencies and Path Picking
- When an artefact depends on a chain sort (like `PathTriangle` depending on `f: Path`), the user can either pick an existing chain artefact or select a contiguous **path** made of content-sort artefacts and/or existing chain artefacts.
- In the Inspector, click **Pick path** for the chain dependency. While path picking is active, the left artefact panel shows the chain sort and its **content sort** (e.g. `Edge` for a `Path` chain) so you can click content-sort artefacts to build the path. Click elements in order, then **Done** to commit (or **Clear** / **Cancel**).
- No dummy chain artefact is inserted into the drawing during path selection; the path is stored directly as a `ChainPath` in `dependencies[key]`.
- Endpoints (`left` and `right`) of the `ChainPath` are derived from the first and last elements in the sequence.
- Equations on consuming sorts (such as `f.left = h.left`) resolve through the `ChainPath` directly to the extremal artefacts.

## Data Attributes

Chain sorts expose the same data attributes as their underlying content sort:

- **Automatic Inheritance**: Chain sorts automatically inherit all data fields declared by their content sort (for example, if `Edge` defines `width: number` and `bend: slider`, `Path` inherits `width` and `bend`). Structure sort declarations still forbid explicit `data` blocks on chain sorts (`"data"` is rejected by structure normalization).
- **Drafts and Artefacts**: Chain artefacts and drafts carry and edit these fields through the standard Inspector data controls and canvas pickers. When creating a chain artefact, inherited required attributes must be supplied, and missing slider attributes receive their content sort defaults automatically.
- **`relativePosition` Remapping**: For `relativePosition` attributes, the target's dependency key is automatically remapped from the content sort's left or right dependency key (`leftDepKey` / `rightDepKey`, e.g. `source` or `target`) to the chain sort's derived `left` or `right` dependency. If a content sort declares a `relativePosition` attribute targeting any other dependency, declaration/materialization fails with a consistency error because a chain sort only possesses `left` and `right` dependencies.

## Rule Matching

- A chain premise in a rule (e.g. `p : Path x y`) is satisfied by **any content path** between the images of the endpoints `x` and `y`.
- No pre-existing `...` artefact is required in the host drawing.
- Injectivity and `mustInvolve` filters inspect all elements of the path.
- When the rule is applied, a rule conclusion chain artefact creates a single `...` artefact in the host drawing.

## Rocq Export

For each chain sort, Rocq export generates an inductive path type indexed by the extremal endpoints, with a single-step constructor and an append-step constructor, along with a concatenation fixpoint:

```coq
Inductive Path : Vertex -> Vertex -> Type :=
| Path_step : forall (x y : Vertex), Edge x y -> Path x y
| Path_cons : forall (x y z : Vertex), Edge x y -> Path y z -> Path x z.

Fixpoint Path_concat {x y z : Vertex} (p1 : Path x y) : Path y z -> Path x z :=
  match p1 in Path a b return Path b z -> Path a z with
  | Path_step e => fun p2 => Path_cons e p2
  | Path_cons e p1' => fun p2 => Path_cons e (Path_concat p1' p2)
  end.
```

Stored `ChainPath` dependencies are exported as exact Rocq terms combining elements via `Path_step` and `Path_concat`.
