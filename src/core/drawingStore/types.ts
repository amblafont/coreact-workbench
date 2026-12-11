import type { ProofTrace } from '../../proof_trace';
import type { Drawing } from '../drawing.svelte.ts';

export interface LayerData {
    id: string;
    name: string;
    parentId: string | null;
    color: string;
    colorEnabled: boolean;
    visible?: boolean;
}

export interface ArtefactData {
    id: string;
    sortName: string;
    layerId: string;
    dependencies: Record<string, string>;
    data: Record<string, any>;
    visible?: boolean;
}

export interface SavedDrawing {
    name: string;
    layers: LayerData[];
    artefacts: ArtefactData[];
    isRule: boolean;
    isFirstOrder: boolean;
    isReversible: boolean;
    isAxiom?: boolean;
    structureName?: string;
    parentName?: string;
    proved?: boolean;
    rocqProof?: string;
    proofTrace?: ProofTrace;
}

/** A resumable copy of one drawing-store entry, used by proof undo. */
export interface DrawingStoreSnapshotEntry {
    name: string;
    saved: SavedDrawing;
    parentName?: string;
    structureName: string;
    proved: boolean;
}

export interface DrawingStoreEntry {
    name: string;
    drawing: Drawing;
    structureName: string;
    localName?: string;
    parentName?: string;
    proved: boolean;
}
