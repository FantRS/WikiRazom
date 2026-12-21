import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Локальний запуск завжди використовує базу цієї копії. Ключі платних API з профілю не успадковуємо.
if (existsSync(resolve("data/pg19.enabled"))) {
    throw new Error("На цьому ПК налаштовано PostgreSQL 19. Використовуйте scripts\\windows\\start.cmd.");
}
if (!existsSync(resolve("../web/dist/index.html"))) {
    throw new Error("Спочатку зберіть вебінтерфейс командою npm run build.");
}
Object.assign(process.env, {
    WIKIRAZOM_LOCAL_SETUP: "1",
    HOST: "127.0.0.1",
    PORT: "3426",
    PUBLIC_URL: "http://127.0.0.1:3426",
    DATABASE_URL: "",
    PGLITE_DIR: resolve("data/pglite"),
    STUDIO_DATA_DIR: resolve("data/studio"),
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
});
await import("./index.js");
