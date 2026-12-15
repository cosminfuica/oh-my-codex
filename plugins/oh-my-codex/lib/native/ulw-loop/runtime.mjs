// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
export class UlwLoopError extends Error {
    code;
    details;
    constructor(message, code, opts){
        super(message, opts?.cause === undefined ? undefined : {
            cause: opts.cause
        });
        this.name = "UlwLoopError";
        this.code = code;
        if (opts?.details !== undefined) {
            this.details = opts.details;
        }
    }
}
export function iso() {
    return new Date().toISOString();
}
