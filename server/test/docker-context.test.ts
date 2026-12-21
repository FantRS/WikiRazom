/**
 * Docker build context: secrets (server/.env, root .env, .local-credentials.txt) and load-test output (accounts with
 * plaintext passwords, agent tokens, PostgreSQL data) must not reach an image. The rules in the root .dockerignore, shared
 * by server/Dockerfile and web/Dockerfile, are matched here with Docker's semantics (a rule excludes the path and
 * everything below it; a double-star segment matches zero or more directories; the last matching rule wins), so a
 * regression fails in the unit run without needing Docker.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Characters that need a backslash in a RegExp outside a character class. */
const REGEX_SPECIAL = ".+^$|(){}[]\\";

/** Converts one .dockerignore pattern (without the leading `!`) to an anchored RegExp over slash-separated paths. */
function patternToRegExp(pattern: string): RegExp {
    let out = "";
    let i = 0;
    while (i < pattern.length) {
        if (pattern.startsWith("**/", i)) {
            out += "(?:.*/)?";
            i += 3;
            continue;
        }
        if (pattern.startsWith("**", i)) {
            out += ".*";
            i += 2;
            continue;
        }
        const ch = pattern.charAt(i);
        if (ch === "*") out += "[^/]*";
        else if (ch === "?") out += "[^/]";
        else out += REGEX_SPECIAL.includes(ch) ? `\\${ch}` : ch;
        i += 1;
    }
    return new RegExp(`^${out}$`);
}

const RULES = readFileSync(new URL("../../.dockerignore", import.meta.url), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
        const negated = line.startsWith("!");
        return { negated, re: patternToRegExp(negated ? line.slice(1) : line) };
    });

/** True when Docker would leave the path out of the build context. Parent directories count, as in Docker. */
function isExcluded(path: string): boolean {
    const parts = path.split("/");
    const candidates = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    let excluded = false;
    for (const rule of RULES) {
        if (candidates.some((candidate) => rule.re.test(candidate))) excluded = !rule.negated;
    }
    return excluded;
}

describe(".dockerignore keeps secrets out of the build context", () => {
    it.each([".env", "server/.env", "server/.env.production", "studio/.env.local", ".local-credentials.txt"])(
        "excludes %s",
        (path) => {
            expect(isExcluded(path)).toBe(true);
        },
    );
});

describe(".dockerignore keeps load-test output out of the image", () => {
    it.each([
        "server/scripts/loadtest/out",
        "server/scripts/loadtest/out/accounts.json",
        "server/scripts/loadtest/out/pgdata/PG_VERSION",
        "server/scripts/loadtest/out/postgres-log.txt",
        "server/scripts/loadtest/out/report-2026-10-16T14-16-06.json",
    ])("excludes %s", (path) => {
        expect(isExcluded(path)).toBe(true);
    });
});

describe(".dockerignore leaves runtime sources in the build context", () => {
    it.each([
        "web/nginx/templates/default.conf.template",
        "studio/client/en.json",
        "studio/client/localize.cjs",
        "package.json",
        "server/src/index.ts",
        "server/scripts/loadtest/seed.ts",
        "server/scripts/loadtest/report.ts",
    ])("keeps %s", (path) => {
        expect(isExcluded(path)).toBe(false);
    });
});
