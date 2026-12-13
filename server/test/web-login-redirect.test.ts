import { describe, expect, it } from "vitest";
import { safeNext as safeNextOrHome } from "../../web/src/safeNext.js";

// LoginPage falls back to "/" when ?next= is refused. The assertions below were written against a guard that
// returned null for a refusal, so a refusal ("/" for anything other than "/") is mapped back to null here.
const ORIGIN = "https://wiki.example";
const safeNext = (raw: string | null): string | null => {
    const result = safeNextOrHome(raw);
    return result === "/" && raw !== "/" ? null : result;
};

/** The value LoginPage sees for ?next=<encodedQuery>, after URLSearchParams decodes it once. */
const nextParam = (encodedQuery: string) => new URLSearchParams(`next=${encodedQuery}`).get("next");

/** The origin a browser would navigate to if this value were used as a link target from this site. */
const landsOn = (target: string) => new URL(target, ORIGIN).origin;

describe("LoginPage safeNext: ?next= must stay on this site", () => {
    it("accepts ordinary same-site paths", () => {
        expect(safeNext("/")).toBe("/");
        expect(safeNext("/p/abc?edit=1")).toBe("/p/abc?edit=1");
        expect(safeNext("/studio/#p-abc")).toBe("/studio/#p-abc");
    });

    it("rejects absolute, protocol-relative and backslash variants", () => {
        expect(safeNext(null)).toBeNull();
        expect(safeNext("")).toBeNull();
        expect(safeNext("https://evil.example/")).toBeNull();
        expect(safeNext("//evil.example")).toBeNull();
        expect(safeNext("/\\evil.example")).toBeNull();
        expect(safeNext("\\\\evil.example")).toBeNull();
        expect(safeNext("javascript:alert(1)")).toBeNull();
        expect(safeNext("evil.example")).toBeNull();
    });

    it("rejects encoded protocol-relative values", () => {
        expect(safeNext(nextParam("%2F%2Fevil.example"))).toBeNull();
        expect(safeNext(nextParam("%2F%5Cevil.example"))).toBeNull();
        expect(safeNext(nextParam("%5C%5Cevil.example"))).toBeNull();
        expect(safeNext(nextParam("https%3A%2F%2Fevil.example"))).toBeNull();
        expect(safeNext(nextParam("javascript%3Aalert(1)"))).toBeNull();
    });

    // Expected: a value the browser resolves to another origin is rejected (or at least never used as a target).
    // Actual: the URL parser drops TAB, LF and CR before resolving, so "/<TAB>/evil.example" becomes "//evil.example"
    // and "/<TAB>\evil.example" becomes "//evil.example" as well. Both pass the startsWith checks. react-router 7
    // currently refuses the cross-origin target ("External navigation is not allowed"), so the visible result is an
    // error after sign-in instead of the intended fallback to "/". Any future window.location use would redirect.
    it.each([
        "/%09/evil.example",
        "/%0A/evil.example",
        "/%0D/evil.example",
        "/%09%5Cevil.example",
        "/%0A%09//evil.example",
    ])("does not accept a value that lands on another origin: ?next=%s", (encodedQuery) => {
        const result = safeNext(nextParam(encodedQuery));
        expect(result === null || landsOn(result) === ORIGIN).toBe(true);
    });
});
