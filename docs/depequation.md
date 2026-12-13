# Sort dependency equations (`depequation`)

Sorts can declare **dependency-path equations** to require that some dependency artefacts (or structured sub-dependencies) are provably equal.

## Syntax

Equations are stored as strings on a sort definition:

```json
"equations": [
  "1.source = o.source",
  "1.target = 2.source",
  "2.target = o.target"
]
```

Each equation has the form:

```text
path = path (= path ...)
```

- Terms are separated by `=`.
- Each term is a **dot-separated dependency path** starting from a dependency of the sort being declared.
- At least two paths are required.

Examples:

- `1.target = 2.source` (leaf endpoint paths)
- `t1.o = t2.1` (non-leaf endpoint paths, when `o`/`1` are structured dependencies)

## Validation rules

When a sort is declared/updated, each equation is parsed and checked:

1. Every path segment must exist in the corresponding dependency sort.
2. Every path must resolve to a known sort.
3. All paths in one equation must resolve to the **same sort**.
4. Paths must have depth `>= 2` (they identify a dependency inside a dependency, not a top-level binder itself).

When an artefact is created/edited, Coreact validates equations by resolving each path from the artefact and checking that the resolved endpoint artefacts are **provably equal** in the drawing (equality connectivity).

## Leaf vs non-leaf endpoints

- **Leaf endpoint**: the path ends at a dependency whose sort has no dependencies of its own (e.g. a `Vertex` reached through an `Edge`).
- **Non-leaf endpoint**: the path ends at a structured dependency whose sort itself has dependencies (e.g. an `Edge` reached through a `Triangle`).

Previously only leaf endpoints were accepted. The format now allows **leaf or non-leaf endpoints**.

### Semantics of non-leaf equations

Equating non-leaf structured dependencies means those artefacts are equal *as structured values*. In particular, it implies equality of their corresponding sub-dependencies (same relative dependency keys).

For example, if `Triangle` has dependencies `1:Edge, 2:Edge, o:Edge` and `Edge` has `source,target:Vertex`, then:

```text
t1.o = t2.1
```

implies the corresponding endpoint equalities:

```text
t1.o.source = t2.1.source
t1.o.target = t2.1.target
```

Coreact's runtime equality check is performed on the resolved endpoint artefacts; Rocq export lowers non-leaf equations by unifying the endpoint paths and their descendant paths so generated headers/proofs identify all implied components.

## Inference (`New sort from root layer`)

`inferSortFromRootLayer` may emit equations when the same dependency artefact is reachable through multiple top-level artefact paths. With non-leaf support, this includes shared intermediate structured dependencies (e.g. shared edges between triangles), enabling patterns like associativity-shaped diagrams.

The inferred equations are reduced to avoid redundancy. Before emitting an equation, inference seeds a path-equality closure with the equations of the dependency sorts, instantiated at every dependency prefix. An equation whose paths are already equal in that closure is omitted. Kept non-leaf equations are also expanded to their implied descendant paths, so a later descendant equation is omitted as well. This means, for example, that a generated `testassoc`-style sort does not repeat the endpoint equations already enforced by its `Triangle` dependencies.

## HRX / export compatibility

- HRX stores equations as the same `equations: string[]` field. **No HRX format change** is required.
- Existing equations remain valid.
- Rocq export accepts equations with non-leaf endpoints by lowering them to component-path unifications.
