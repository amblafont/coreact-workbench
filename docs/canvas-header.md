# Canvas header box

The canvas header box lists the sorts that participate in the current drawing
but have **no drawing implementation**. Those sorts produce no visible geometry,
so their artefacts cannot be found by looking at the canvas. The header gives
each of them a small, layer-coloured bullet that can be hovered to reveal its
dependency chain.

## What appears in the box

The box is an overlay pinned to the top-left of the canvas. It is hidden when
the drawing has no artefacts of any implementation-less sort.

For each qualifying sort it shows:

- the sort name (the local name when a structure is selected), and
- one circular bullet per artefact of that sort in the current drawing.

A bullet uses the colour of the artefact's layer. If the layer has no custom
colour, the default layer blue is used.

A sort qualifies when its `SortSource` is missing or its draw body is empty.
This is the same condition the HRX exporter uses to decide whether to write a
`<structure>/<Sort>.js` section. Typical examples are structural sorts created
with **`+ sort from root`** and the built-in `Equality` pseudo-sort.

## Hover to highlight dependencies

Hovering (or keyboard-focusing) a bullet highlights the artefact and all of its
transitive dependencies on the canvas, exactly like hovering an artefact in the
left-hand Artefacts panel: participating artefacts stay at full opacity and
everything else dims to 50%.

Clicking a bullet inspects the artefact through the normal artefact-click path,
so it also works while picking dependencies, merging, or extending an equality.

## Tutorial: find an invisible structural artefact

1. Select a structure and draw a pattern in the root layer, for example three
   edges forming a triangle.
2. Click **`+ sort from root`** in the Artefacts panel and name the new sort
   `Triangle`. This creates a structural sort with no draw function.
3. Create an artefact of the new `Triangle` sort (or load a drawing that already
   contains one). Because the sort has no drawing implementation, the artefact
   draws nothing on the canvas.
4. The canvas header now shows a `Triangle` category. Hovering its bullets
   highlights the edges and vertices that the invisible Triangle depends on.

The header is only a UI aid: it is not part of the drawing and is never
included in HRX export.
