import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	describeEachEngine,
	type EngineName,
	type FixtureServer,
	startFixtureServer,
	WEBKIT_PARTIAL_TAB_LOOP,
} from "@a11y-pulse/integration-harness";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { AuditRunnerResult } from "../../src/run-audits";
import { type ReproducibleNode, STATE_EXPLORER_AUDIT_ID } from "../../src/to-axe/state-explorer";
import { type HostileServer, startHostileServer } from "../helpers/hostile-server";
import { AXE_ONLY, EXPLORER_AND_DIALOG_FOCUS, EXPLORER_ONLY } from "../helpers/skip";

// The built CLI, exactly as `npx @a11y-pulse/audit-runner` runs it. `npm run build` puts it there.
const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

const ENGINE_FLAGS: Record<EngineName, readonly string[]> = {
	puppeteer: [],
	"playwright-chromium": ["--engine", "playwright", "--browser", "chromium"],
	"playwright-firefox": ["--engine", "playwright", "--browser", "firefox"],
	"playwright-webkit": ["--engine", "playwright", "--browser", "webkit"],
};

const AXE_ONLY_FLAGS = ["--skip", AXE_ONLY.join(",")];

const EXPLORER_ONLY_FLAGS = ["--skip", EXPLORER_ONLY.join(",")];

type Exit = { code: number | null; stdout: string; stderr: string };

type Running = {
	exit: Promise<Exit>;
	pid: number;
	signal: (signal: NodeJS.Signals) => void;
};

/** The processes started directly by `pid`: for the CLI, the browser it launched. */
async function childrenOf(pid: number): Promise<number[]> {
	try {
		const { stdout } = await promisify(execFile)("pgrep", ["-P", String(pid)]);

		return stdout.split("\n").filter(Boolean).map(Number);
	} catch {
		// pgrep exits 1 when there are none.
		return [];
	}
}

function start(args: readonly string[]): Running {
	const child = spawn(process.execPath, [CLI, ...args], { stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	let stderr = "";

	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});

	return {
		exit: new Promise((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (code) => resolve({ code, stdout, stderr }));
		}),
		pid: child.pid ?? 0,
		signal: (signal) => child.kill(signal),
	};
}

let server: HostileServer;
let pages: FixtureServer;
let outputDir: string;

beforeAll(async () => {
	expect(existsSync(CLI), `${CLI} is missing. Run \`npm run build\` first.`).toBe(true);

	server = await startHostileServer();
	pages = await startFixtureServer(new URL("pages", import.meta.url));
	outputDir = await mkdtemp(join(tmpdir(), "a11y-pulse-cli-"));
});

afterAll(async () => {
	await server.close();
	await pages.close();
	await rm(outputDir, { recursive: true, force: true });
});

describeEachEngine<null>(
	"a11y-pulse-runner CLI (e2e)",
	{
		// Only here to pick the engines and skip the ones with no browser: the CLI launches its own.
		adaptor: { puppeteer: () => null, playwright: () => null },
		unsupported: {
			"playwright-webkit": WEBKIT_PARTIAL_TAB_LOOP,
		},
	},
	(engine) => {
		const run = (...args: string[]): Promise<Exit> =>
			start([...args, ...ENGINE_FLAGS[engine.name]]).exit;

		it("exits 0 and writes the JSON report to stdout", async () => {
			const { code, stdout } = await run(`${server.url}/ok.html`, ...AXE_ONLY_FLAGS);

			expect(code).toBe(0);

			const report = JSON.parse(stdout) as AuditRunnerResult;
			expect(report.url).toBe(`${server.url}/ok.html`);
			expect(report.passes.map((audit) => audit.id)).toContain("document-title");
		});

		it("writes the report to --output, creating its directory, and leaves stdout empty", async () => {
			const output = join(outputDir, engine.name, "nested", "report.json");
			const { code, stdout, stderr } = await run(
				`${server.url}/ok.html`,
				...AXE_ONLY_FLAGS,
				"--output",
				output,
			);

			expect(code).toBe(0);
			expect(stdout).toBe("");
			expect(stderr).toContain(`Results written to ${output}`);

			const report = JSON.parse(await readFile(output, "utf8")) as AuditRunnerResult;
			expect(report.url).toBe(`${server.url}/ok.html`);
			expect(report.testEngine.name).toBe("axe-core");
		});

		it("prints the readable summary with --format simple", async () => {
			const { code, stdout } = await run(
				`${server.url}/ok.html`,
				...AXE_ONLY_FLAGS,
				"--format",
				"simple",
			);

			expect(code).toBe(0);
			expect(stdout).toContain("No failed audits");
			expect(() => JSON.parse(stdout)).toThrow();
		});

		it("exits 1 without a report when the page responds with an HTTP error", async () => {
			for (const [path, status] of [
				["/missing", 404],
				["/error", 500],
			] as const) {
				const { code, stdout, stderr } = await run(`${server.url}${path}`, "--format", "simple");

				expect(code).toBe(1);
				expect(stdout).toBe("");
				expect(stderr).toContain(`responded with HTTP ${status}`);
				expect(stderr).toContain("--ignore-http-errors");
			}
		});

		it("exits 1 without a report when the response is not HTML", async () => {
			const { code, stdout, stderr } = await run(`${server.url}/data.json`);

			expect(code).toBe(1);
			expect(stdout).toBe("");
			expect(stderr).toContain("is application/json, not an HTML page");
		});

		it("audits an error page when told to, and says so", async () => {
			const { code, stdout, stderr } = await run(
				`${server.url}/missing`,
				...AXE_ONLY_FLAGS,
				"--ignore-http-errors",
			);

			expect(code).toBe(0);
			expect(stderr).toContain("Warning:");
			expect(stderr).toContain("responded with HTTP 404. Auditing it anyway.");
			expect((JSON.parse(stdout) as AuditRunnerResult).url).toBe(`${server.url}/missing`);
		});

		it("audits a page whose network never goes idle, with a warning", async () => {
			const { code, stdout, stderr } = await run(
				`${server.url}/never-idle.html`,
				...AXE_ONLY_FLAGS,
				"--timeout",
				"1500",
			);

			expect(code).toBe(0);
			expect(stderr).toContain("The network was still busy after 1500ms");
			expect((JSON.parse(stdout) as AuditRunnerResult).url).toBe(`${server.url}/never-idle.html`);
		});

		it("exits 1 when the page does not load within --timeout", async () => {
			const { code, stdout, stderr } = await run(`${server.url}/hang`, "--timeout", "1000");

			expect(code).toBe(1);
			expect(stdout).toBe("");
			expect(stderr).toContain("did not finish loading within 1000ms");
		});

		it("gets past a dialog raised while the page loads", async () => {
			const { code, stdout } = await run(`${server.url}/alert-on-load.html`, ...AXE_ONLY_FLAGS);

			expect(code).toBe(0);
			expect((JSON.parse(stdout) as AuditRunnerResult).url).toBe(
				`${server.url}/alert-on-load.html`,
			);
		});

		it("returns within --max-duration from a page that has stopped responding", async () => {
			const startedAt = Date.now();
			const { code, stdout } = await run(
				`${server.url}/blocked.html`,
				...AXE_ONLY_FLAGS,
				"--max-duration",
				"4000",
			);
			const took = Date.now() - startedAt;

			expect(code).toBe(0);
			// The limit, plus launching and closing a browser whose page will not close cleanly.
			expect(took).toBeLessThan(4000 + 15_000);

			const report = JSON.parse(stdout) as AuditRunnerResult;

			expect(report.url).toBe(`${server.url}/blocked.html`);
			expect(report.passes).toEqual([]);
			expect(report.violations).toEqual([]);
			expect(
				report.incomplete.every((audit) => audit.tags.includes("a11y-pulse.audit-failed")),
			).toBe(true);
			expect(report.incomplete.map((audit) => audit.id)).toContain("axe-core");
		});

		it("exits 143 on SIGTERM during the tab pass, reporting nothing", async () => {
			const output = join(outputDir, engine.name, "terminated.json");
			const tabbing = server.requested("/tabbing");
			const running = start([
				`${server.url}/many-buttons.html`,
				"--skip",
				"moving-content",
				"--output",
				output,
				...ENGINE_FLAGS[engine.name],
			]);

			await tabbing;
			running.signal("SIGTERM");

			const { code, stdout, stderr } = await running.exit;

			expect(code).toBe(143);
			expect(stdout).toBe("");
			expect(stderr).not.toContain("Results written");
			expect(existsSync(output)).toBe(false);
			expect(await childrenOf(running.pid)).toEqual([]);
		});

		it("exits 1 without a report when the browser dies mid-run", async () => {
			const tabbing = server.requested("/tabbing");
			const running = start([
				`${server.url}/many-buttons.html`,
				"--skip",
				"moving-content",
				...ENGINE_FLAGS[engine.name],
			]);

			await tabbing;

			const browsers = await childrenOf(running.pid);
			expect(browsers.length).toBeGreaterThan(0);

			for (const pid of browsers) {
				process.kill(pid, "SIGKILL");
			}

			const { code, stdout, stderr } = await running.exit;

			expect(code).toBe(1);
			expect(stdout).toBe("");
			expect(stderr).toContain("closed during the run");
		});

		it("exits 130 when interrupted, without leaving a report", async () => {
			const running = start([`${server.url}/hang`, ...ENGINE_FLAGS[engine.name]]);

			// Long enough for the browser to be up and waiting on a response that never comes.
			await new Promise((resolve) => setTimeout(resolve, 3000));
			running.signal("SIGINT");

			const { code, stdout } = await running.exit;

			expect(code).toBe(130);
			expect(stdout).toBe("");
		});
	},
);

describeEachEngine<null>(
	"a11y-pulse-runner CLI --explore (e2e)",
	{ adaptor: { puppeteer: () => null, playwright: () => null } },
	(engine) => {
		const run = (path: string, ...args: string[]): Promise<Exit> =>
			start([`${pages.url}/interaction/${path}`, ...args, ...ENGINE_FLAGS[engine.name]]).exit;

		it("checks focus for the named dialog through the built CLI", async () => {
			const { code, stdout } = await start([
				`${pages.url}/dialogs/native.html`,
				"--explore",
				"#open-good",
				"--explore-kind",
				"dialog",
				"--explore-dialog-focus",
				"--skip",
				EXPLORER_AND_DIALOG_FOCUS.join(","),
				...ENGINE_FLAGS[engine.name],
			]).exit;

			expect(code).toBe(0);

			const report = JSON.parse(stdout) as AuditRunnerResult;
			const modal = report.passes.find(({ id }) => id === "dialog-focus-management");

			expect(modal?.nodes).toMatchObject([
				{
					target: ["#open-good"],
					reproduce: [{ key: "Enter", text: "Focus Edit address and press Enter." }],
				},
			]);
		});

		it("leaves unmarked dialog openers alone in automatic focus checks", async () => {
			const { code, stdout } = await start([
				`${pages.url}/dialogs/native.html`,
				"--explore-auto",
				"5",
				"--explore-kinds",
				"dialog",
				"--explore-dialog-focus",
				"--skip",
				EXPLORER_AND_DIALOG_FOCUS.join(","),
				...ENGINE_FLAGS[engine.name],
			]).exit;

			expect(code).toBe(0);

			const report = JSON.parse(stdout) as AuditRunnerResult;

			expect(report.inapplicable.map(({ id }) => id)).toEqual(
				expect.arrayContaining(["state-explorer", "dialog-focus-management"]),
			);
		});

		it("reports what opening the disclosure revealed, with the step that reproduces it", async () => {
			const { code, stdout } = await run(
				"shipping.html",
				"--explore",
				"#ship-toggle",
				...EXPLORER_ONLY_FLAGS,
			);

			expect(code).toBe(0);

			const report = JSON.parse(stdout) as AuditRunnerResult;
			const postcode = report.violations
				.filter((audit) => audit.id === "label")
				.flatMap((audit) => audit.nodes)
				.find((node) => node.target.join() === "#postcode") as ReproducibleNode | undefined;

			expect(postcode?.reproduce?.[0]?.text).toBe("Open Shipping.");
		});
	},
);

describeEachEngine<null>(
	"a11y-pulse-runner CLI --explore-auto (e2e)",
	{ adaptor: { puppeteer: () => null, playwright: () => null } },
	(engine) => {
		const run = (path: string, ...args: string[]): Promise<Exit> =>
			start([`${pages.url}/interaction/${path}`, ...args, ...ENGINE_FLAGS[engine.name]]).exit;

		it("explores one control from each group the page has", async () => {
			const { code, stdout } = await run(
				"faq.html",
				"--explore-auto",
				"2",
				...EXPLORER_ONLY_FLAGS,
				"--format",
				"json",
			);

			expect(code).toBe(0);

			const report = JSON.parse(stdout) as AuditRunnerResult;
			const explored = [...report.passes, ...report.incomplete]
				.filter((audit) => audit.id === STATE_EXPLORER_AUDIT_ID)
				.flatMap((audit) => audit.nodes);

			expect(explored.map((node) => node.any[0]?.data.coverage.outcome)).toEqual([
				"explored",
				"explored",
			]);
		});
	},
);

it("exits 1 when --explore-auto is not a positive whole number", async () => {
	const { code, stdout, stderr } = await start(["https://example.com", "--explore-auto", "0"]).exit;

	expect(code).toBe(1);
	expect(stdout).toBe("");
	expect(stderr).toContain("--explore-auto needs a whole number of controls, 1 or more.");
});

it("exits 1 when --explore-kind or --explore-kinds is given without the flag it qualifies", async () => {
	const kind = await start(["https://example.com", "--explore-kind", "tab"]).exit;

	expect(kind.code).toBe(1);
	expect(kind.stdout).toBe("");
	expect(kind.stderr).toContain("--explore-kind requires --explore.");

	const kinds = await start(["https://example.com", "--explore", "#a", "--explore-kinds", "tab"])
		.exit;

	expect(kinds.code).toBe(1);
	expect(kinds.stderr).toContain("--explore-kinds requires --explore-auto.");
});

it("exits 1 when --explore is given with axe-core skipped", async () => {
	const { code, stdout, stderr } = await start([
		"https://example.com",
		"--explore",
		"#ship-toggle",
		"--skip",
		"axe-core",
	]).exit;

	expect(code).toBe(1);
	expect(stdout).toBe("");
	expect(stderr).toContain("--explore needs axe-core. Remove it from --skip.");
});

it("exits 1 when --explore is given with state-explorer skipped", async () => {
	const { code, stdout, stderr } = await start([
		"https://example.com",
		"--explore",
		"#ship-toggle",
		"--skip",
		"state-explorer",
	]).exit;

	expect(code).toBe(1);
	expect(stdout).toBe("");
	expect(stderr).toContain("--explore cannot be combined with skipping state-explorer.");
});

it("exits 1 with the usage on bad arguments, and 0 for --help", async () => {
	const bad = await start(["--nope"]).exit;

	expect(bad.code).toBe(1);
	expect(bad.stderr).toContain("Unknown option: --nope");
	expect(bad.stderr).toContain("Usage:");

	const help = await start(["--help"]).exit;

	expect(help.code).toBe(0);
	expect(help.stdout).toContain("Exit codes:");
	expect(help.stdout).toContain("143  Terminated");
	expect(help.stdout).toContain("need review");

	const unknown = await start(["https://example.com", "--skip", "not-an-audit"]).exit;

	expect(unknown.code).toBe(1);
	expect(unknown.stderr).toContain("Invalid value for --skip: not-an-audit");

	const list = await start(["--list-audits"]).exit;

	expect(list.code).toBe(0);
	expect(list.stdout.trim().split("\n")).toEqual(
		expect.arrayContaining(["axe-core", "moving-content", "disclosure-operability", "reflow"]),
	);
});
