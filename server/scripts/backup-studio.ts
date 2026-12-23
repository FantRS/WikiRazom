import { statSync } from "node:fs";
import { join } from "node:path";

// Studio зберігає в БД опис, зокрема розмір, і окремо файл files/<project>/<id>.
export function verifyStudioFile(dir: string, col: string, id: string, size: unknown): void {
    const project = /^projects\/([^/]+)\/files$/.exec(col)?.[1];
    const segment = /^(?!\.\.?$)[A-Za-z0-9_\-.~:@+]{1,200}$/;
    if (!project || !segment.test(project) || !segment.test(id)) throw new Error("Некоректне посилання на вкладення Studio");
    const file = statSync(join(dir, "files", project, id), { throwIfNoEntry: false });
    if (!file?.isFile() || file.size !== size) throw new Error(`Вкладення Studio відсутнє або має неправильний розмір: ${project}/${id}`);
}
