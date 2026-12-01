import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DrawingStore, SortStore } from '../src/index.svelte.ts';
import { registerDefaultSorts } from '../src/default_sorts/index.ts';
import { loadHrxArchive } from '../src/hrx/load.ts';
import { replayRocqProofTrace } from '../src/proof_trace_replay.ts';
import type { DrawingStoreEntry } from '../src/index.svelte.ts';

const args = process.argv.slice(2);
const check = args.includes('--check');
const positional = args.filter(arg => !arg.startsWith('--'));

if (positional.length === 0) {
    console.error('Usage: npm run replay:trace -- <archive.hrx|drawings.json> [rule-name] [--check]');
    process.exit(2);
}

const [fileArg, ruleArg] = positional;
const file = resolve(fileArg);
const sortStore = new SortStore();
registerDefaultSorts(sortStore);
const drawingStore = new DrawingStore();

try {
    const text = readFileSync(file, 'utf8');
    if (file.toLowerCase().endsWith('.hrx')) {
        loadHrxArchive(text, sortStore, drawingStore);
    } else {
        drawingStore.importDrawingsJSON(text, sortStore);
    }
} catch (err) {
    console.error(`Could not load '${file}': ${(err as Error).message}`);
    process.exit(2);
}

const traced: DrawingStoreEntry[] = drawingStore.getAllDrawings().filter(entry => !!entry.drawing.proofTrace);
const selected = ruleArg
    ? traced.filter(entry =>
        entry.name === ruleArg ||
        entry.drawing.proofTrace?.drawingName === ruleArg
    )
    : traced;

if (selected.length === 0) {
    console.error(ruleArg
        ? `No drawing with a proof trace named '${ruleArg}' was found in '${file}'.`
        : `No drawing with a proof trace was found in '${file}'.`);
    process.exit(2);
}

function firstDifference(recorded: string, replay: string): string {
    const a = recorded.split('\n');
    const b = replay.split('\n');
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
        if (a[i] !== b[i]) {
            return `  line ${i + 1}:\n    recorded: ${a[i] ?? '(missing)'}\n    replayed: ${b[i] ?? '(missing)'}`;
        }
    }
    return '  (no line difference found; trailing whitespace or newlines differ)';
}

let replayErrors = 0;
let differences = 0;
for (const entry of selected) {
    const trace = entry.drawing.proofTrace!;
    console.log(`=== ${entry.name} (${trace.steps.length} recorded step${trace.steps.length === 1 ? '' : 's'}) ===`);
    try {
        const result = replayRocqProofTrace(trace, drawingStore, sortStore);
        console.log(result.script);
        if (result.expectedScript === null) {
            console.log('No recorded script is attached to this drawing.');
        } else if (result.matchesRecorded) {
            console.log('Replay matches the recorded script.');
        } else {
            differences++;
            console.log('Replay differs from the recorded script:');
            console.log(firstDifference(result.expectedScript, result.script));
        }
    } catch (err) {
        replayErrors++;
        console.error(`Replay failed: ${(err as Error).message}`);
    }
    console.log('');
}

if (replayErrors > 0 || (check && differences > 0)) {
    process.exit(1);
}
