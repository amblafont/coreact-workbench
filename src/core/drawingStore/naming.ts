import type { DrawingStoreState } from './state';

/** First name derived from `requestedName` not used in the store or reserved elsewhere. */
export function suggestUniqueName(
    state: DrawingStoreState,
    requestedName: string,
    reservedNames: Iterable<string> = []
): string {
    const reserved = new Set(reservedNames);
    if (!state.drawings.has(requestedName) && !reserved.has(requestedName)) {
        return requestedName;
    }
    let i = 1;
    while (state.drawings.has(`${requestedName} (${i})`) || reserved.has(`${requestedName} (${i})`)) {
        i++;
    }
    return `${requestedName} (${i})`;
}

export function uniqueName(state: DrawingStoreState, requestedName: string): string {
    return suggestUniqueName(state, requestedName);
}

// Drawings are displayed as a forest: roots first, then each drawing's
// children. Ordering therefore only makes sense among siblings, so a
// missing parent is treated as a root (matching the drawings panel).
export function effectiveParentName(state: DrawingStoreState, name: string): string | undefined {
    const parentName = state.meta.get(name)?.parentName;
    return parentName && state.drawings.has(parentName) ? parentName : undefined;
}

export function siblingNames(state: DrawingStoreState, name: string): string[] {
    if (!state.drawings.has(name)) {
        return [];
    }
    const parentName = effectiveParentName(state, name);
    return Array.from(state.drawings.keys())
        .filter(other => effectiveParentName(state, other) === parentName);
}
