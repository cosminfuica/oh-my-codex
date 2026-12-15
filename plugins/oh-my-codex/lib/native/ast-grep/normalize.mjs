// Modified for Codex from OMO v5.1.118, packages/ast-grep-mcp/src/normalize.ts. See NOTICE.md.
import { posix, win32 } from "node:path";
function object(value, label) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`Invalid ${label}`);
    return value;
}
function number(value, label) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`Invalid ${label}`);
    return value;
}
function point(raw, byteOffset) {
    const value = object(raw, "range point");
    return {
        line: number(value.line, "line") + 1,
        column: number(value.column, "column"),
        byteOffset: number(byteOffset, "byte offset")
    };
}
function slash(value) {
    return value.replaceAll("\\", "/");
}
function isWindowsPath(value) {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}
function stablePath(file, workdir) {
    if (isWindowsPath(file) || isWindowsPath(workdir)) {
        const root = win32.resolve(workdir);
        const absolute = win32.resolve(root, file);
        const relative = win32.relative(root, absolute);
        const inside = relative === "" || !relative.startsWith("..\\") && relative !== ".." && !win32.isAbsolute(relative);
        return slash(inside ? relative || "." : absolute);
    }
    const root = posix.resolve(workdir);
    const absolute = posix.resolve(root, file);
    const relative = posix.relative(root, absolute);
    const inside = relative === "" || !relative.startsWith("../") && relative !== ".." && !posix.isAbsolute(relative);
    return inside ? relative || "." : absolute;
}
function nodeText(value) {
    if (typeof value === "string") return value;
    const node = object(value, "metavariable node");
    return typeof node.text === "string" ? node.text : "";
}
function nodeByteRange(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const range = object(value.range, "metavariable range");
    const bytes = object(range.byteOffset, "metavariable byte range");
    return typeof bytes.start === "number" && typeof bytes.end === "number" ? {
        start: bytes.start,
        end: bytes.end
    } : null;
}
function normalizeMetavariables(raw, text, matchStart) {
    const meta = raw === undefined ? {} : object(raw, "metaVariables");
    const singles = meta.single === undefined ? {} : object(meta.single, "single metavariables");
    const multis = meta.multi === undefined ? {} : object(meta.multi, "multi metavariables");
    const single = {};
    const multi = {};
    for (const [name, value] of Object.entries(singles))single[name] = nodeText(value);
    for (const [name, value] of Object.entries(multis)){
        if (!Array.isArray(value) || value.length === 0) {
            multi[name] = "";
            continue;
        }
        const first = nodeByteRange(value[0]);
        const last = nodeByteRange(value[value.length - 1]);
        const bytes = Buffer.from(text, "utf8");
        const start = (first?.start ?? matchStart) - matchStart;
        const end = (last?.end ?? matchStart) - matchStart;
        multi[name] = start >= 0 && end >= start && end <= bytes.length ? new TextDecoder("utf-8", {
            fatal: true
        }).decode(bytes.subarray(start, end)) : value.map(nodeText).join("");
    }
    return {
        single,
        multi
    };
}
export function normalizeMatch(rawValue, workdir) {
    const raw = object(rawValue, "ast-grep record");
    const text = typeof raw.text === "string" ? raw.text : "";
    const file = typeof raw.file === "string" ? raw.file : "";
    const range = object(raw.range, "range");
    const bytes = object(range.byteOffset, "byte range");
    const startByte = number(bytes.start, "start byte offset");
    const normalized = {
        path: stablePath(file, workdir),
        ...typeof raw.language === "string" ? {
            language: raw.language.toLowerCase()
        } : {},
        text,
        range: {
            start: point(range.start, startByte),
            end: point(range.end, number(bytes.end, "end byte offset"))
        },
        metavariables: normalizeMetavariables(raw.metaVariables, text, startByte)
    };
    const consumed = new Set([
        "text",
        "range",
        "file",
        "lines",
        "language",
        "metaVariables",
        "charCount",
        "transformed"
    ]);
    for (const [key, value] of Object.entries(raw))if (!consumed.has(key)) normalized[key] = value;
    return normalized;
}
export function normalizeRecords(records, workdir) {
    return records.map((record)=>normalizeMatch(record, workdir)).sort((left, right)=>{
        const pathOrder = left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
        return pathOrder || left.range.start.byteOffset - right.range.start.byteOffset;
    });
}
