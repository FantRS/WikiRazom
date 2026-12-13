/**
 * Workspace settings: registry, store and live checks. Consumers import from here.
 *
 * Wiring (index.ts / http.ts):
 *   const settings = await createSettingsStore(db, { dataDir });  // once, at start-up
 *   registerSettingsRoutes(app, ctx, settings);                    // in buildApp
 * Anywhere else: settingsFor(db).get("ai.answerModel") (per database, no threading), or settingValue(key) in
 * synchronous code. Async readers await `store.ready` once before the first read.
 */
export * from "./registry.js";
export * from "./store.js";
export * from "./checks.js";
