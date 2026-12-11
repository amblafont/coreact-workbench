import {
    analyseHrxArchive,
    applyHrxImportPlan,
    validateHrxPlan
} from '../../../hrx/load';
import { exportHrx } from '../../../hrx/export';
import {
    ui,
    sortStore,
    drawingStore,
    pushToast
} from '../state.svelte.ts';
import { clearProofUndoHistory } from '../proofUndo.svelte.ts';
import { setActiveDrawing } from './session';

export async function importDrawingsFile(file: File): Promise<void> {
    await importHrxFile(file);
}

export async function importHrxFile(file: File): Promise<void> {
    const text = await file.text();
    try {
        const plan = analyseHrxArchive(text, sortStore, drawingStore, { ui: true });
        ui.hrxImport = { fileName: file.name, text, plan };
    } catch (err) {
        pushToast('error', `Error importing HRX archive:\n${(err as Error).message}`);
    }
}

export function cancelHrxImport(): void {
    ui.hrxImport = null;
}

export function applyHrxImport(): void {
    const session = ui.hrxImport;
    if (!session) return;
    if (validateHrxPlan(session.plan, sortStore, drawingStore).hasErrors) return;

    try {
        clearProofUndoHistory();
        const { plan } = session;
        const result = applyHrxImportPlan(session.text, plan, sortStore, drawingStore);

        const parts: string[] = [];
        if (result.sortsAdded.length > 0) {
            parts.push(`added sorts: ${result.sortsAdded.join(', ')}`);
        }
        const replacedDrawFunctions = plan.sorts.filter(row => row.kind === 'existing' && row.replaceDrawFunctions);
        if (replacedDrawFunctions.length > 0) {
            parts.push(`replaced draw functions for sorts: ${replacedDrawFunctions.map(row => row.name).join(', ')}`);
        }
        const replacedEquations = plan.sorts.filter(row => row.kind === 'existing' && !row.keepEquations && row.weakerEquations);
        if (replacedEquations.length > 0) {
            parts.push(`replaced equations for sorts: ${replacedEquations.map(row => row.name).join(', ')}`);
        }
        if (result.sortsKeptWithExistingEquations.length > 0) {
            parts.push(`kept existing equations for sorts: ${result.sortsKeptWithExistingEquations.join(', ')}`);
        }
        if (result.modulesAdded.length > 0) {
            parts.push(`added modules: ${result.modulesAdded.join(', ')}`);
        }
        if (result.structuresAdded.length > 0) {
            parts.push(`added structures: ${result.structuresAdded.join(', ')}`);
        }
        if (result.structuresReplaced.length > 0) {
            parts.push(`replaced structures: ${result.structuresReplaced.join(', ')}`);
        }
        for (const drawing of result.drawings) {
            if (drawing.action === 'kept') continue;
            if (drawing.action === 'replaced') {
                parts.push(`replaced '${drawing.name}' with imported data`);
            } else if (drawing.action === 'renamed') {
                parts.push(`renamed '${drawing.requestedName}' -> '${drawing.name}'`);
            } else {
                parts.push(`added '${drawing.name}'`);
            }
        }
        if (result.drawings.some(d => d.action === 'replaced' && d.name === ui.activeDrawingName)) {
            setActiveDrawing(ui.activeDrawingName!);
        }
        pushToast('info', `Imported HRX archive.\n${parts.join('\n')}`);
        ui.hrxImport = null;
    } catch (err) {
        pushToast('error', `Error importing HRX archive:\n${(err as Error).message}`);
    }
}

export function downloadHrxFile(names: string[]): void {
    try {
        const hrx = exportHrx(names, sortStore, drawingStore);
        const blob = new Blob([hrx], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'drawings.hrx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        pushToast('error', `Error exporting HRX archive:\n${(err as Error).message}`);
    }
}
