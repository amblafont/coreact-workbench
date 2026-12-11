import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import HrxImportModal from './HrxImportModal.svelte';
import { drawingStore, sortStore, ui } from './store.svelte.ts';
import { analyseHrxArchive, loadHrxArchive } from '../hrx/load.ts';
import { parseHrx, serializeHrx } from '../hrx/codec.ts';
import { PROOF_TRACE_VERSION } from '../proof_trace';

const EXAMPLE = readFileSync(resolve(process.cwd(), 'test-fixtures/hrx/newformat.hrx'), 'utf8');

function group(title: string): HTMLElement {
    const headings = Array.from(document.querySelectorAll('.hrx-group-title')) as HTMLElement[];
    const heading = headings.find(element => element.textContent?.includes(title));
    if (!heading) throw new Error(`Group not found: ${title}`);
    return heading.parentElement as HTMLElement;
}

function buttonIn(container: HTMLElement, label: string): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll('button'))
        .find(element => element.textContent?.trim() === label);
    if (!button) throw new Error(`Button not found: ${label}`);
    return button as HTMLButtonElement;
}

function actionButton(label: string): HTMLButtonElement {
    const actions = document.querySelector('.modal-actions') as HTMLElement;
    return buttonIn(actions, label);
}

function namedRow(name: string): HTMLElement {
    const row = Array.from(document.querySelectorAll('.hrx-row'))
        .find(element => element.textContent?.includes(name)) as HTMLElement | undefined;
    if (!row) throw new Error(`Row not found: ${name}`);
    return row;
}

function sortRow(name: string): HTMLElement {
    return namedRow(name);
}

function hasButton(container: HTMLElement, label: string): boolean {
    return Array.from(container.querySelectorAll('button')).some(element => element.textContent?.trim() === label);
}

/**
 * Same sorts as the example, but with a changed Vertex source, weaker Triangle
 * equations, and an exact Triangle source so only Vertex can be replaced.
 */
function archiveWithDifferences(): string {
    const sections = parseHrx(EXAMPLE).sections;
    const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
    const triangle = sortStore.getSort('category.Triangle')!;
    structures[0].sorts.push({
        name: 'Triangle',
        data: triangle.attributes,
        deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' },
        equations: []
    });
    sections.set('structures.json', JSON.stringify(structures));
    sections.set('category/Vertex.js', `${sections.get('category/Vertex.js')}\n// changed\n`);
    sections.set('category/Triangle.js', sortStore.getSortSource('category.Triangle')!.drawBody);
    return serializeHrx(sections);
}

function drawingsSectionName(sections: Map<string,string>): string {
    for (const key of sections.keys()) {
        if (key === 'drawings.json' || key.endsWith('/drawings.json')) return key;
    }
    throw new Error('No drawings section');
}

function modifiedDrawingArchive(mutate: (drawing: Record<string, any>) => void): string {
    const sections = parseHrx(EXAMPLE).sections;
    const key = drawingsSectionName(sections);
    const payload = JSON.parse(sections.get(key)!);
    mutate(payload.drawings[0]);
    sections.set(key, JSON.stringify(payload));
    return serializeHrx(sections);
}

function archiveWithDrawingDataChange(): string {
    return modifiedDrawingArchive(drawing => {
        drawing.artefacts[0].data.position = [999, 999];
    });
}

function archiveWithDifferentDrawing(): string {
    return modifiedDrawingArchive(drawing => {
        drawing.artefacts.pop();
    });
}

function archiveWithProofChange(rocqProof = 'Lemma Example_rule : True.\nProof. exact I. Qed.\n'): string {
    return modifiedDrawingArchive(drawing => {
        drawing.rocqProof = rocqProof;
        drawing.proofTrace = {
            version: PROOF_TRACE_VERSION,
            drawingName: 'Example',
            usedRuleNames: [],
            steps: []
        };
    });
}

function emptyArchive(): string {
    const sections = parseHrx(EXAMPLE).sections;
    sections.set('structures.json', JSON.stringify([{ name: 'category', sorts: [] }]));
    const key = drawingsSectionName(sections);
    sections.set(key, '{"drawings":[]}\n');
    return serializeHrx(sections);
}

function subsectionElements(title: string): Element[] {
    const headings = Array.from(document.querySelectorAll('.hrx-subtitle'));
    const heading = headings.find(element => element.textContent?.includes(title));
    if (!heading) throw new Error(`Subsection not found: ${title}`);
    const children = Array.from(heading.parentElement!.children);
    const start = children.indexOf(heading) + 1;
    const end = children.findIndex((element, index) => index > start && element.classList.contains('hrx-subtitle'));
    return children.slice(start, end === -1 ? children.length : end);
}

function archiveWithOnlyUnchangedSorts(): string {
    const sections = parseHrx(EXAMPLE).sections;
    for (const name of ['Vertex', 'Edge']) {
        sections.set(`category/${name}.js`, sortStore.getSortSource(`category.${name}`)!.drawBody);
    }
    return serializeHrx(sections);
}

function archiveWithIncompatibleEquations(): string {
    const sections = parseHrx(EXAMPLE).sections;
    const structures = JSON.parse(sections.get('structures.json')!) as Array<any>;
    const triangle = sortStore.getSort('category.Triangle')!;
    structures[0].sorts.push({
        name: 'Triangle',
        data: triangle.attributes,
        deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' },
        equations: ['1.source = 1.target']
    });
    sections.set('structures.json', JSON.stringify(structures));
    sections.set('category/Triangle.js', sortStore.getSortSource('category.Triangle')!.drawBody);
    return serializeHrx(sections);
}

describe('HRX import preview dialog', () => {
    let component: ReturnType<typeof mount> | undefined;

    function render(): void {
        component = mount(HrxImportModal, { target: document.body });
        flushSync();
    }

    function open(text: string = EXAMPLE): void {
        ui.hrxImport = {
            fileName: 'drawings.hrx',
            text,
            plan: analyseHrxArchive(text, sortStore, drawingStore, { ui: true })
        };
    }

    beforeEach(() => {
        sortStore.clear();
        drawingStore.clear();
        drawingStore.setStructure({
            name: 'category',
            sorts: [
                { name: 'Vertex', data: { position: 'position' }, deps: {} },
                { name: 'Edge', data: { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, deps: { source: 'Vertex', target: 'Vertex' } },
                { name: 'Triangle', data: { bend: { type: 'slider', min: -500, max: 500, default: 0 } }, deps: { '1': 'Edge', '2': 'Edge', o: 'Edge' }, equations: ['1.source = o.source', '1.target = 2.source', '2.target = o.target'] }
            ]
        });
        sortStore.newSort('category.Vertex', {}, { position: 'position' }, () => null);
        sortStore.setSortSource('category.Vertex', { drawBody: 'return 1;', requires: [] });
        sortStore.newSort('category.Edge', { source: 'category.Vertex', target: 'category.Vertex' }, { width: 'number', bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null);
        sortStore.setSortSource('category.Edge', { drawBody: 'return 1;', requires: [] });
        sortStore.newSort('category.Triangle', { '1': 'category.Edge', '2': 'category.Edge', o: 'category.Edge' }, { bend: { type: 'slider', min: -500, max: 500, default: 0 } }, () => null, undefined, [
            '1.source = o.source',
            '1.target = 2.source',
            '2.target = o.target'
        ]);
        sortStore.setSortSource('category.Triangle', { drawBody: 'return 1;', requires: [] });
        ui.hrxImport = null;
        ui.toasts = [];
    });

    afterEach(() => {
        if (component) {
            unmount(component);
            component = undefined;
        }
        document.body.innerHTML = '';
        ui.hrxImport = null;
    });

    it('groups the four kinds of rows and shows their defaults', () => {
        open();
        render();

        expect(Array.from(document.querySelectorAll('.hrx-group-title')).map(element => element.textContent?.trim())).toEqual([
            'Algebraic structures (1)',
            'Sorts already in the workspace (2)',
            'Drawings to add (1)'
        ]);
        expect(document.body.textContent).not.toContain('None in this archive.');

        const existingSorts = group('Sorts already in the workspace');
        expect(existingSorts.textContent).toContain('Vertex');
        expect(existingSorts.textContent).toContain('Edge');
        expect(hasButton(existingSorts, 'Keep equations')).toBe(false);
        expect(buttonIn(existingSorts, 'Replace draw functions').getAttribute('aria-pressed')).toBe('false');

        const newDrawings = group('Drawings to add');
        expect(newDrawings.textContent).toContain('category.Example');
        expect(buttonIn(newDrawings, 'Add').getAttribute('aria-pressed')).toBe('true');
        expect(newDrawings.querySelector('input')).toBeNull();
    });

    it('shows only structure changes for an archive with no drawings or sort changes', () => {
        open(emptyArchive());
        render();

        expect(Array.from(document.querySelectorAll('.hrx-group-title')).map(element => element.textContent?.trim())).toEqual([
            'Algebraic structures (1)'
        ]);
        expect(document.body.textContent).not.toContain('Nothing to import.');
        expect(actionButton('Import').disabled).toBe(false);
    });

    it('collapses existing sorts with nothing to decide into one line', () => {
        open(archiveWithOnlyUnchangedSorts());
        render();

        const existingSorts = group('Sorts already in the workspace');
        expect(existingSorts.querySelector('.hrx-compact')?.textContent?.trim()).toBe('category.Vertex, category.Edge');
        expect(existingSorts.querySelector('.hrx-row')).toBeNull();
        expect(existingSorts.querySelector('button')).toBeNull();
    });

    it('shows and updates only the toggles whose values actually differ', () => {
        open(archiveWithDifferences());
        render();
        const vertex = sortRow('category.Vertex');
        expect(hasButton(vertex, 'Keep equations')).toBe(false);
        const replace = buttonIn(vertex, 'Replace draw functions');
        expect(replace.getAttribute('aria-pressed')).toBe('false');
        replace.click();
        flushSync();
        expect(replace.getAttribute('aria-pressed')).toBe('true');
        expect(ui.hrxImport!.plan.sorts.find(row => row.name === 'category.Vertex')!.replaceDrawFunctions).toBe(true);

        const triangle = sortRow('category.Triangle');
        expect(hasButton(triangle, 'Replace draw functions')).toBe(false);
        const keep = buttonIn(triangle, 'Keep equations');
        expect(keep.textContent?.trim()).toBe('Keep equations');
        expect(keep.getAttribute('aria-pressed')).toBe('true');
        keep.click();
        flushSync();
        expect(keep.getAttribute('aria-pressed')).toBe('false');
        expect(ui.hrxImport!.plan.sorts.find(row => row.name === 'category.Triangle')!.keepEquations).toBe(false);

        const skip = buttonIn(group('Drawings to add'), 'Skip');
        skip.click();
        flushSync();
        expect(skip.getAttribute('aria-pressed')).toBe('true');
        expect(ui.hrxImport!.plan.drawings[0].decision).toBe('skip');
        expect(actionButton('Import').disabled).toBe(false);
    });

    it('hides the equation toggle when the equations are incompatible', () => {
        open(archiveWithIncompatibleEquations());
        render();

        const triangle = sortRow('category.Triangle');
        expect(hasButton(triangle, 'Keep equations')).toBe(false);
        expect(actionButton('Import').disabled).toBe(true);
        expect(document.body.textContent).toMatch(/incompatible equations|different dependencies, data fields, or equations/);
    });

    it('shows identical drawings as a compact, always-skipped line', () => {
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        open();
        render();

        const existing = group('Drawings already in the workspace');
        expect(existing.textContent).toContain('Identical (skipped)');
        expect(existing.querySelector('.hrx-compact')?.textContent?.trim()).toBe('category.Example');
        expect(existing.querySelector('.hrx-row')).toBeNull();
        expect(existing.querySelector('button')).toBeNull();
        expect(ui.hrxImport!.plan.drawings[0]).toMatchObject({ collision: 'duplicate', decision: 'skip' });
    });

    it('distinguishes drawings whose data differs and defaults to Skip', () => {
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        open(archiveWithDrawingDataChange());
        render();

        expect(subsectionElements('Only data differs').map(element => element.textContent).join(' '))
            .toContain('category.Example');
        const row = namedRow('category.Example');
        expect(buttonIn(row, 'Skip').getAttribute('aria-pressed')).toBe('true');
        expect(hasButton(row, 'Replace')).toBe(true);
        expect(hasButton(row, 'Rename')).toBe(true);

        buttonIn(row, 'Rename').click();
        flushSync();
        const input = row.querySelector('input') as HTMLInputElement;
        expect(input).toBeTruthy();
        input.value = 'My copy';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        flushSync();
        expect(ui.hrxImport!.plan.drawings[0].renameTo).toBe('My copy');
    });

    it('offers one coupled choice for drawings that only differ in their proof', () => {
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        open(archiveWithProofChange());
        render();

        expect(subsectionElements('Only proofs differ').map(element => element.textContent).join(' '))
            .toContain('category.Example');
        const row = namedRow('category.Example');
        expect(buttonIn(row, 'Use imported').getAttribute('aria-pressed')).toBe('true');
        expect(buttonIn(row, 'Keep existing').getAttribute('aria-pressed')).toBe('false');
        expect(ui.hrxImport!.plan.drawings[0]).toMatchObject({
            collision: 'proofOnly',
            proofDiffers: true,
            traceDiffers: true,
            useImportedProof: true,
            decision: 'replace'
        });

        buttonIn(row, 'Keep existing').click();
        flushSync();
        expect(buttonIn(row, 'Keep existing').getAttribute('aria-pressed')).toBe('true');
        expect(ui.hrxImport!.plan.drawings[0]).toMatchObject({ useImportedProof: false, decision: 'skip' });

        buttonIn(row, 'Use imported').click();
        flushSync();
        expect(buttonIn(row, 'Use imported').getAttribute('aria-pressed')).toBe('true');
        expect(ui.hrxImport!.plan.drawings[0]).toMatchObject({ useImportedProof: true, decision: 'replace' });
    });

    it('defaults a proof-only row to keeping the workspace proof when the imported proof is empty', () => {
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        open(archiveWithProofChange(''));
        render();

        const row = namedRow('category.Example');
        expect(buttonIn(row, 'Keep existing').getAttribute('aria-pressed')).toBe('true');
        expect(ui.hrxImport!.plan.drawings[0]).toMatchObject({
            collision: 'proofOnly',
            useImportedProof: false,
            decision: 'skip'
        });
    });

    it('distinguishes structurally different drawings', () => {
        loadHrxArchive(EXAMPLE, sortStore, drawingStore);
        open(archiveWithDifferentDrawing());
        render();

        expect(Array.from(document.querySelectorAll('.hrx-subtitle')).map(element => element.textContent?.trim()))
            .toEqual(['Different structure']);
        expect(subsectionElements('Different structure').map(element => element.textContent).join(' '))
            .toContain('category.Example');
        const row = namedRow('category.Example');
        expect(buttonIn(row, 'Skip').getAttribute('aria-pressed')).toBe('true');
        expect(hasButton(row, 'Replace')).toBe(true);
        expect(hasButton(row, 'Rename')).toBe(true);
    });

    it('allows import when a sort has no drawing JS section', () => {
        const sections = parseHrx(EXAMPLE).sections;
        sections.delete('category/Edge.js');
        open(serializeHrx(sections));
        render();

        expect(document.body.textContent).not.toContain('has no category/Edge.js section');
        expect(actionButton('Import').disabled).toBe(false);
        // Edge is still importable (missing source is allowed) and appears in the preview.
        expect(document.body.textContent).toContain('Edge');
    });

    it('commits the plan on Import and closes on Cancel', () => {
        open();
        render();
        actionButton('Import').click();
        flushSync();
        expect(ui.hrxImport).toBeNull();
        expect(drawingStore.getDrawing('category.Example')).toBeDefined();

        open();
        flushSync();
        actionButton('Cancel').click();
        flushSync();
        expect(ui.hrxImport).toBeNull();
        expect(drawingStore.getDrawing('Example (1)')).toBeUndefined();
    });
});
