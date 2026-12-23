import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders } from "node:http";
import { Readable, Writable } from "node:stream";
import { MessageChannel, type MessagePort, type Worker } from "node:worker_threads";
import { AppError } from "./types.js";

export const unavailable = () => new AppError(503, "unavailable", "Студія схем тимчасово недоступна");

// Для кожного запиту окремий канал. Зупинка worker закриває його, незавершені операції не повторюємо.
export interface RpcRequest {
    method: string;
    args: unknown[];
    reply: MessagePort;
}

export function call<T>(target: Worker | MessagePort, method: string, args: unknown[], timeout = 45_000): Promise<T> {
    return new Promise((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();
        const timer = setTimeout(() => port1.close(), timeout);
        port1.once("close", () => { clearTimeout(timer); reject(unavailable()); });
        port1.once("message", (msg) => {
            if (msg.ok) resolve(msg.result);
            else reject(unavailable());
            port1.close();
        });
        target.postMessage({ method, args, reply: port2 }, [port2]);
    });
}

export async function answer({ method, args, reply }: RpcRequest, services: object): Promise<void> {
    try {
        if (!Object.hasOwn(services, method)) throw unavailable();
        const result = await Reflect.apply(Reflect.get(services, method), services, args);
        reply.postMessage({ ok: true, result });
    } catch {
        reply.postMessage({ ok: false });
    } finally {
        reply.close();
    }
}

export interface RequestFrame {
    port: MessagePort;
    headers: IncomingMessage["headers"];
    url: string | undefined;
    method: string | undefined;
    socket: { remoteAddress?: string; encrypted?: boolean };
}

export function refuse(res: ServerResponse): void {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Retry-After": "2" });
    res.end(JSON.stringify({ error: unavailable().message }));
}

// Вхідний потік читаємо на вимогу. Відповідь передається далі лише після запису попереднього фрагмента.
export function forward(worker: Worker, req: IncomingMessage, res: ServerResponse): void {
    const { port1: wire, port2 } = new MessageChannel();
    const { headers, url, method, socket } = req;
    const frame: RequestFrame = {
        port: port2, headers, url, method,
        socket: { remoteAddress: socket.remoteAddress, encrypted: "encrypted" in socket && !!socket.encrypted },
    };
    const body = req.iterator({ destroyOnReturn: false });
    wire.on("message", (msg) => {
        if (res.destroyed || res.writableEnded) return;
        if (msg.read) {
            void body.next().then(
                part => wire.postMessage({ body: part.done ? null : part.value }),
                () => wire.close(),
            );
        } else if (msg.status) {
            res.writeHead(msg.status, msg.headers);
        } else if (msg.chunk) {
            res.write(msg.chunk, () => wire.postMessage({ ack: true }));
        } else if (msg.end) res.end();
    });
    wire.once("close", () => {
        if (!req.complete && !req.destroyed) req.resume();
        refuse(res);
    });
    res.once("close", () => wire.close());
    req.once("error", () => wire.close());
    worker.postMessage({ frame }, [port2]);
}

// Адаптер використовує ті самі поля запиту, заголовки, IP проксі та потоки, які читає studio/app.js.
// Внутрішнього HTTP-порту немає. SSE і довгі опитування закриваються за сигналом від клієнта.
export function receive(frame: RequestFrame, handle: (req: IncomingMessage, res: ServerResponse) => void): void {
    const { port, ...fields } = frame;
    const req = Object.assign(new Readable({
        autoDestroy: false,
        read() { port.postMessage({ read: true }); },
    }), fields);
    let ack: (() => void) | undefined;
    const headers: OutgoingHttpHeaders = {};
    const res = Object.assign(new Writable({
        write(chunk, _encoding, done) {
            ack = done;
            port.postMessage({ chunk });
        },
        final(done) { port.postMessage({ end: true }); done(); },
    }), {
        req, headersSent: false,
        setHeader(name: string, value: string) { headers[name] = value; },
        writeHead(status: number, extra: OutgoingHttpHeaders = {}) {
            this.headersSent = true;
            port.postMessage({ status, headers: { ...headers, ...extra } });
        },
    });
    port.on("message", msg => {
        if (msg.ack) {
            const done = ack;
            ack = undefined;
            done?.();
        } else if ("body" in msg) req.push(msg.body === null ? null : Buffer.from(msg.body));
    });
    req.on("error", () => port.close());
    res.on("error", () => port.close());
    req.once("close", () => port.close());
    res.once("close", () => port.close());
    port.once("close", () => {
        req.destroy(req.readableEnded ? undefined : unavailable());
        res.destroy();
    });
    handle(req as unknown as IncomingMessage, res as unknown as ServerResponse);
}
