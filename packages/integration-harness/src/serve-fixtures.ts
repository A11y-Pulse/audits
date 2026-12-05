import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CONTENT_TYPES: Record<string, string> = {
	".css": "text/css",
	".html": "text/html",
	".js": "text/javascript",
	".json": "application/json",
	".svg": "image/svg+xml",
	".vtt": "text/vtt",
};

export type RecordedRequest = {
	method: string;
	path: string;
	/** Path of the page that made the request, from its `Referer`, when it sent one. */
	referrer: string | undefined;
	/** The request's headers, with lower-case names, as Node received them. */
	headers: http.IncomingHttpHeaders;
};

/** Extra response headers, either the same for every file or chosen per request path. */
export type FixtureHeaders =
	| Record<string, string>
	| ((pathname: string) => Record<string, string> | undefined);

export type FixtureServerOptions = {
	/** Sent with every file served, for fixtures that need a Content-Security-Policy and the like. */
	headers?: FixtureHeaders;
};

export type FixtureServer = {
	url: string;
	/** Every request received, in order, including the ones that 404. */
	requests: RecordedRequest[];
	close: () => Promise<void>;
};

/**
 * Serve the files under `dir` over HTTP on a free port, recording every request.
 */
export async function startFixtureServer(
	dir: string | URL,
	options: FixtureServerOptions = {},
): Promise<FixtureServer> {
	const root = path.resolve(dir instanceof URL ? fileURLToPath(dir) : dir);
	const requests: RecordedRequest[] = [];

	const server = http.createServer(async (req, res) => {
		const { pathname } = new URL(req.url ?? "/", "http://localhost");
		const referer = req.headers.referer;
		requests.push({
			method: req.method ?? "GET",
			path: pathname,
			referrer: referer ? new URL(referer).pathname : undefined,
			headers: req.headers,
		});

		let name: string;

		try {
			name = decodeURIComponent(pathname).replace(/^\//, "") || "index.html";
		} catch {
			res.writeHead(400);
			res.end("bad request");

			return;
		}

		// Resolve within the root and reject anything that escapes it.
		const target = path.resolve(root, name);

		if (target !== root && !target.startsWith(root + path.sep)) {
			res.writeHead(403);
			res.end("forbidden");

			return;
		}

		try {
			const body = await readFile(target);
			const contentType = CONTENT_TYPES[path.extname(target)] ?? "application/octet-stream";
			const extra =
				typeof options.headers === "function" ? options.headers(pathname) : options.headers;
			res.writeHead(200, { "Content-Type": contentType, ...extra });
			res.end(body);
		} catch {
			res.writeHead(404);
			res.end("not found");
		}
	});

	await new Promise<void>((resolve) => server.listen(0, resolve));

	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;

	return {
		url: `http://localhost:${port}`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
