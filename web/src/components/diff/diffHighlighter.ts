/**
 * Replaces the entry of `@git-diff-view/lowlight`; web/vite.config.ts aliases that package name to this file.
 *
 * The original entry calls `createLowlight(all)` on import, so every highlight.js grammar ended up in the diff chunk
 * (about 340 kB gzipped). The diff views show Markdown source only, so this registers Markdown and xml (the Markdown
 * grammar needs xml for inline HTML) and nothing else. Fenced code is not highlighted by the Markdown grammar, so other
 * languages would not change the output.
 *
 * The exports match the original module, because `@git-diff-view/core` and `@git-diff-view/react` re-export them.
 */
import { createLowlight } from "lowlight";
import markdown from "highlight.js/lib/languages/markdown";
import xml from "highlight.js/lib/languages/xml";

const lowlight = createLowlight();
lowlight.register({ markdown, xml });

interface AstNode {
    type: string;
    value?: string;
    children?: AstNode[];
    startIndex?: number;
    endIndex?: number;
    lineNumber?: number;
}

interface SyntaxItem {
    value: string;
    lineNumber: number;
    valueLength: number;
    nodeList: { node: AstNode; wrapper: AstNode | undefined }[];
}

/** Splits highlighted text into per-line segments (same logic as the original @git-diff-view/lowlight). */
export function processAST(ast: { children?: AstNode[] }): {
    syntaxFileObject: Record<number, SyntaxItem>;
    syntaxFileLineNumber: number;
} {
    let lineNumber = 1;
    const syntaxObj: Record<number, SyntaxItem> = {};

    const loopAST = (nodes: AstNode[], wrapper: AstNode | undefined) => {
        nodes.forEach((node) => {
            if (node.type === "text") {
                const text = node.value ?? "";
                if (text.indexOf("\n") === -1) {
                    const valueLength = text.length;
                    const current = syntaxObj[lineNumber];
                    if (!current) {
                        node.startIndex = 0;
                        node.endIndex = valueLength - 1;
                        syntaxObj[lineNumber] = { value: text, lineNumber, valueLength, nodeList: [{ node, wrapper }] };
                    } else {
                        node.startIndex = current.valueLength;
                        node.endIndex = node.startIndex + valueLength - 1;
                        current.value += text;
                        current.valueLength += valueLength;
                        current.nodeList.push({ node, wrapper });
                    }
                    node.lineNumber = lineNumber;
                    return;
                }

                const lines = text.split("\n");
                node.children = node.children || [];
                for (let i = 0; i < lines.length; i++) {
                    const value = i === lines.length - 1 ? lines[i] : lines[i] + "\n";
                    const currentLine = i === 0 ? lineNumber : ++lineNumber;
                    const valueLength = value.length;
                    const child: AstNode = {
                        type: "text",
                        value,
                        startIndex: Infinity,
                        endIndex: Infinity,
                        lineNumber: currentLine,
                    };
                    const current = syntaxObj[currentLine];
                    if (!current) {
                        child.startIndex = 0;
                        child.endIndex = valueLength - 1;
                        syntaxObj[currentLine] = { value, lineNumber: currentLine, valueLength, nodeList: [{ node: child, wrapper }] };
                    } else {
                        child.startIndex = current.valueLength;
                        child.endIndex = child.startIndex + valueLength - 1;
                        current.value += value;
                        current.valueLength += valueLength;
                        current.nodeList.push({ node: child, wrapper });
                    }
                    node.children.push(child);
                }
                node.lineNumber = lineNumber;
                return;
            }

            if (node.children) {
                loopAST(node.children, node);
                node.lineNumber = lineNumber;
            }
        });
    };

    loopAST(ast.children ?? [], undefined);
    return { syntaxFileObject: syntaxObj, syntaxFileLineNumber: lineNumber };
}

/** Type-level helper in the original package; never called at runtime. */
export function _getAST(): object {
    return {};
}

const versions = "0.1.8";

let maxLineToIgnoreSyntax = 2000;
const ignoreSyntaxHighlightList: (string | RegExp)[] = [];

const highlighter = {
    name: "lowlight",
    type: "class" as const,
    get maxLineToIgnoreSyntax(): number {
        return maxLineToIgnoreSyntax;
    },
    setMaxLineToIgnoreSyntax(value: number) {
        maxLineToIgnoreSyntax = value;
    },
    get ignoreSyntaxHighlightList(): (string | RegExp)[] {
        return ignoreSyntaxHighlightList;
    },
    setIgnoreSyntaxHighlightList(value: (string | RegExp)[]) {
        ignoreSyntaxHighlightList.length = 0;
        ignoreSyntaxHighlightList.push(...value);
    },
    getAST(raw: string, fileName?: string, lang?: string) {
        if (
            fileName &&
            ignoreSyntaxHighlightList.some((item) => (item instanceof RegExp ? item.test(fileName) : fileName === item))
        ) {
            return undefined;
        }
        if (lang && lowlight.registered(lang)) return lowlight.highlight(lang, raw);
        return lowlight.highlightAuto(raw);
    },
    processAST(ast: { children?: AstNode[] }) {
        return processAST(ast);
    },
    hasRegisteredCurrentLang(lang: string): boolean {
        return lowlight.registered(lang);
    },
    getHighlighterEngine: () => lowlight,
};

export { versions, highlighter };
