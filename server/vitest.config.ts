import { configDefaults, defineConfig } from "vitest/config";

/**
 * Two projects. Correctness assertions (statuses, query counts, payload sizes, row counts) run in "unit", which is what
 * `npm test` runs. Wall-clock, event-loop and heap budgets live only in test/perf-*.test.ts and run in "perf", one file at
 * a time, so other tests cannot load the machine while a budget is measured. `npm run test:all` runs both, in sequence.
 */
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "unit",
                    include: ["test/**/*.test.ts"],
                    exclude: [...configDefaults.exclude, "test/perf-*.test.ts"],
                },
            },
            {
                test: {
                    name: "perf",
                    include: ["test/perf-*.test.ts"],
                    exclude: [...configDefaults.exclude],
                    fileParallelism: false,
                    sequence: { concurrent: false },
                    testTimeout: 300_000,
                    hookTimeout: 300_000,
                },
            },
        ],
    },
});
