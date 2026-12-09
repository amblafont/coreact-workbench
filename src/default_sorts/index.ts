import type { AttributeType, SortStore, DrawingStore, StructureDefinition } from '../index.svelte.ts';
import { buildModuleApi, compileDrawFunction, parseRequires } from '../hrx/moduleRuntime';
import metadata from './sorts.json';

// The JS bodies are generated from the TypeScript drawing functions by the
// drawBodies Vite plugin. Deriving them with fn.toString() at runtime breaks in
// production builds, where the bundler renames `data`/`context`.
import geometryBody from 'virtual:draw-body/geometry';
import vertexBody from 'virtual:draw-body/Vertex';
import edgeBody from 'virtual:draw-body/Edge';
import pullbackBody from 'virtual:draw-body/Pullback';
import triangleBody from 'virtual:draw-body/Triangle';
import squareBody from 'virtual:draw-body/Square';
import isMonoBody from 'virtual:draw-body/isMono';
import isIdBody from 'virtual:draw-body/isId';
import eqEdgesBody from 'virtual:draw-body/EqEdges';

// HRX section bodies are trimmed when parsed, so the generated bodies receive
// the same treatment as the old functionBody() sources to avoid false conflicts.
const body = (raw: string): string => raw.trim();

const geometrySource = body(geometryBody);
const drawBodies: Record<string, string> = {
    Vertex: body(vertexBody),
    Edge: body(edgeBody),
    Pullback: body(pullbackBody),
    Triangle: body(triangleBody),
    Square: body(squareBody),
    isMono: body(isMonoBody),
    isId: body(isIdBody),
    EqEdges: body(eqEdgesBody)
};

export function defaultCategoryStructure(): StructureDefinition {
    const records = metadata as unknown as Array<{
        name: string;
        data: Record<string, unknown>;
        deps: Record<string, string>;
        equations?: string[];
    }>;
    return {
        name: 'category',
        sorts: records.map(r => ({
            name: r.name,
            data: r.data as Record<string, AttributeType>,
            deps: r.deps,
            equations: r.equations
        }))
    };
}

/** Register the built-in sorts together with the source used by HRX export. */
export function registerDefaultSorts(sortStore: SortStore, drawingStore?: DrawingStore): void {
    if (sortStore.getSort('Vertex')) {
        if (drawingStore && !drawingStore.getStructure('category')) {
            drawingStore.setStructure(defaultCategoryStructure());
        }
        return;
    }

    sortStore.registerModuleSource('geometry', {
        source: geometrySource,
        requires: parseRequires(geometrySource)
    });
    sortStore.registerModuleSource('category/geometry', {
        source: geometrySource,
        requires: parseRequires(geometrySource)
    });
    const moduleSources = sortStore.getAllModuleSources();
    const api = buildModuleApi(moduleSources, moduleSources.keys());

    const records = metadata as unknown as Array<{
        name: string;
        data: Record<string, unknown>;
        deps: Record<string, string>;
        equations?: string[];
    }>;
    for (const record of records) {
        if (sortStore.getSort(record.name)) continue;
        const drawBody = drawBodies[record.name];
        if (!drawBody) {
            throw new Error(`Consistency Check Failed: No draw body for built-in sort '${record.name}'.`);
        }
        sortStore.newSort(
            record.name,
            record.deps,
            record.data as Record<string, AttributeType>,
            compileDrawFunction(drawBody, api),
            undefined,
            record.equations
        );
        const def = sortStore.getSort(record.name)!;
        def.localName = record.name;
        sortStore.setSortSource(record.name, {
            drawBody,
            requires: parseRequires(drawBody)
        });
    }

    if (drawingStore && !drawingStore.getStructure('category')) {
        drawingStore.setStructure(defaultCategoryStructure());
    }
}
