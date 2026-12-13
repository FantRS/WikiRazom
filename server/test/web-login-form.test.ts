import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source-level checks for the login form. Chrome can autofill saved credentials without updating React state, so the
// submit button must never depend on field values, and the inputs must carry the names submit reads from FormData.
const source = readFileSync(fileURLToPath(new URL("../../web/src/pages/LoginPage.tsx", import.meta.url)), "utf8");
const styles = readFileSync(fileURLToPath(new URL("../../web/src/styles/admin.css", import.meta.url)), "utf8");

/** Opening tags of one JSX component. `=>` is matched first so arrow functions inside attributes do not end the tag. */
function openingTags(component: string): string[] {
    return [...source.matchAll(new RegExp(`<${component}\\b(?:=>|[^>])*>`, "g"))].map((match) => match[0]);
}

function fieldTag(component: "TextInput" | "PasswordInput", name: string): string {
    const tag = openingTags(component).find((candidate) => candidate.includes(`name="${name}"`));
    if (tag === undefined) throw new Error(`no ${component} with name="${name}"`);
    return tag;
}

describe("LoginPage submit button", () => {
    it("is disabled only while the request is busy", () => {
        const submit = openingTags("Button").find((tag) => tag.includes('type="submit"'));
        expect(submit).toBeDefined();
        const disabled = submit?.match(/\bdisabled=\{([^}]*)\}/)?.[1];
        expect(disabled ?? "busy").toBe("busy");
    });

    it("never gates any control on the email or password values", () => {
        expect(source).not.toMatch(/disabled=\{[^}]*\b(email|password)\b/);
    });
});

describe("LoginPage inputs", () => {
    it("names the fields so the submit handler can read them from the form", () => {
        expect(fieldTag("TextInput", "email")).toMatch(/\btype="email"/);
        expect(fieldTag("PasswordInput", "password")).toBeTruthy();
    });

    it("keeps the autocomplete hints that let Chrome offer saved credentials", () => {
        expect(fieldTag("TextInput", "email")).toContain('autoComplete="username"');
        expect(fieldTag("PasswordInput", "password")).toContain('autoComplete={setup ? "new-password" : "current-password"}');
        expect(fieldTag("TextInput", "owner")).toContain('autoComplete="name"');
        expect(source.indexOf("if (setup === null) return")).toBeGreaterThan(0);
        expect(source.indexOf("if (setup === null) return")).toBeLessThan(source.indexOf("<form "));
    });

    it("has no native required attribute, so the browser does not block submit before Mantine errors show", () => {
        expect(fieldTag("TextInput", "email")).not.toMatch(/\brequired\b/);
        expect(fieldTag("PasswordInput", "password")).not.toMatch(/\brequired\b/);
    });

    it("reads the submitted values from the form, with state as fallback", () => {
        expect(source).toContain("new FormData(event.currentTarget)");
        expect(source).toMatch(/form\.get\("email"\)/);
        expect(source).toMatch(/form\.get\("password"\)/);
    });

    it("validates empty fields on submit with Mantine errors and focuses the first one", () => {
        expect(source).toContain('"Введіть email"');
        expect(source).toContain('"Введіть пароль"');
        expect(fieldTag("TextInput", "email")).toContain("error={emailError}");
        expect(fieldTag("PasswordInput", "password")).toContain("error={passwordError}");
        expect(source).toMatch(/emailRef\.current\?\.focus\(\)/);
    });

    it("syncs autofilled values through the autofill animation hook", () => {
        expect(styles).toMatch(/@keyframes wrz-autofill-start\s*\{\s*\}/);
        expect(styles).toMatch(/input:-webkit-autofill\s*\{[^}]*animation-name:\s*wrz-autofill-start/);
        expect(source).toContain('AUTOFILL_ANIMATION = "wrz-autofill-start"');
        expect(fieldTag("TextInput", "email")).toContain("onAnimationStart=");
        expect(fieldTag("PasswordInput", "password")).toContain("onAnimationStart=");
    });
});
