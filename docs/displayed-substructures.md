# Displayed substructures

A substructure can be displayed over another sibling substructure by using
`displayedOver` instead of a `structure`/`remap` pair. Sort names from the displayed
substructure are lifted into the containing structure as `<key>.<localSort>`, and
each lifted sort gets a projection dependency on the corresponding sort of the base
substructure.

For example, if `B` is a normal `category` substructure and `A` is displayed over
`B`, then `A.Edge` is canonicalized as `DisplayedCat.A.Edge`.

## Own sorts may depend on displayed sorts

Own sorts are materialized together with all substructure sorts in one
dependency-aware topological pass. This means an own sort can reference a sort
materialized by a displayed (or normal) substructure using its local name:

```ts
drawingStore.setStructure({
    name: 'DisplayedCat',
    sorts: [
        { name: 'Vertex', copyOf: 'category.Vertex' },
        // Resolves to DisplayedCat.A.Edge
        { name: 'MarkedEdge', deps: { e: 'A.Edge' } }
    ],
    substructures: {
        B: { structure: 'category', remap: { Vertex: 'Vertex' } },
        A: { displayedOver: 'B' }
    }
} as any, sortStore);
```

The dependency is resolved to the canonical sort name, and the displayed sort
keeps its usual projection dependency (for example, `A.Edge.B` points to
`DisplayedCat.B.Edge`) and projection equations.

Dependency resolution covers own sorts, normal substructure sorts, and displayed
substructure sorts uniformly. If those dependencies form a cycle, materialization
fails with an explicit `Consistency Check Failed` error naming the stuck sorts.
