import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { batchCloseControls, type BatchPhase } from "../../web/src/google/batchClose.js";

// The batch Drive import keeps running after its dialog is gone, so the dialog must not close while it runs. The rule
// is pure (batchCloseControls); the wiring checks that the Modal takes it for the X, Escape and the backdrop, and that
// an unmounted dialog stops the run. The dialog itself needs a browser, so its source is read here.
const dialog = readFileSync(fileURLToPath(new URL("../../web/src/google/BatchImportDialog.tsx", import.meta.url)), "utf8");

const BEFORE_AND_AFTER_RUN: BatchPhase[] = ["scan", "preview", "done", "error"];

describe("batchCloseControls: how the batch import dialog can be closed", () => {
    it.each(BEFORE_AND_AFTER_RUN)("keeps the X, Escape and the backdrop open in the %s step", (phase) => {
        expect(batchCloseControls(phase)).toEqual({ closeButton: true, escape: true, clickOutside: true });
    });

    it("shuts the X, Escape and the backdrop while the run goes on", () => {
        expect(batchCloseControls("run")).toEqual({ closeButton: false, escape: false, clickOutside: false });
    });
});

describe("BatchImportDialog wiring", () => {
    it("takes the Modal's X, Escape and backdrop from batchCloseControls", () => {
        expect(dialog).toMatch(/withCloseButton=\{closing\.closeButton\}/);
        expect(dialog).toMatch(/closeOnEscape=\{closing\.escape\}/);
        expect(dialog).toMatch(/closeOnClickOutside=\{closing\.clickOutside\}/);
    });

    it("stops the run when the dialog unmounts, the way Cancel does", () => {
        expect(dialog).toMatch(/return\s*\(\)\s*=>\s*\{\s*cancelled\.current\s*=\s*true;?\s*\}/);
    });
});
