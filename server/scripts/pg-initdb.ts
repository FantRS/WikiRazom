/**
 * Arguments of initdb for the throwaway PostgreSQL clusters of the tests, the load test and the restore check.
 *
 * The cluster gets UTF-8 and, on Linux, the C.UTF-8 locale. Without a locale initdb takes the environment's, which is
 * the plain C locale in a container without LANG: pg_trgm then sees no letters in Cyrillic words, so typo search finds
 * nothing, unlike the production server (the postgres image runs en_US.utf8). Windows and macOS default to a UTF-8
 * locale already.
 */
export function initdbArgs(dataDir: string, user: string, pwFile: string, auth = "password"): string[] {
    return ["-D", dataDir, "-U", user, "-A", auth, "--pwfile", pwFile, "-E", "UTF8", ...(process.platform === "linux" ? ["--locale=C.UTF-8"] : [])];
}
