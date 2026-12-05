import { describe, expect, it } from "vitest";
import { parseArgs } from "./cli-args.js";

describe("parseArgs", () => {
	it("accepts a single http(s) url, defaulting to puppeteer and chromium", () => {
		expect(parseArgs(["https://example.com/a"])).toEqual({
			kind: "run",
			url: "https://example.com/a",
			engine: "puppeteer",
			browser: "chromium",
			format: "json",
		});
		expect(parseArgs(["http://localhost:3000"])).toEqual({
			kind: "run",
			url: "http://localhost:3000/",
			engine: "puppeteer",
			browser: "chromium",
			format: "json",
		});
	});

	it("accepts an engine and browser, spelled either way", () => {
		expect(parseArgs(["--engine", "playwright", "https://a.test"])).toEqual({
			kind: "run",
			url: "https://a.test/",
			engine: "playwright",
			browser: "chromium",
			format: "json",
		});
		expect(parseArgs(["https://a.test", "--engine=playwright", "--browser=webkit"])).toEqual({
			kind: "run",
			url: "https://a.test/",
			engine: "playwright",
			browser: "webkit",
			format: "json",
		});
	});

	it("rejects an unsupported engine or browser", () => {
		expect(parseArgs(["--engine", "selenium", "https://a.test"])).toEqual({
			kind: "error",
			message: "Unsupported engine: selenium. Expected puppeteer or playwright.",
		});
		expect(parseArgs(["--engine", "playwright", "--browser", "edge", "https://a.test"])).toEqual({
			kind: "error",
			message: "Unsupported browser: edge. Expected chromium, firefox, webkit.",
		});
	});

	it("accepts an output file, spelled any way", () => {
		const expected = {
			kind: "run",
			url: "https://a.test/",
			engine: "puppeteer",
			browser: "chromium",
			format: "json",
			output: "out/results.json",
		};

		expect(parseArgs(["https://a.test", "-o", "out/results.json"])).toStrictEqual(expected);
		expect(parseArgs(["--output", "out/results.json", "https://a.test"])).toStrictEqual(expected);
		expect(parseArgs(["https://a.test", "--output=out/results.json"])).toStrictEqual(expected);
	});

	it("accepts a format", () => {
		expect(parseArgs(["https://a.test", "--format", "simple"])).toMatchObject({
			kind: "run",
			format: "simple",
		});
		expect(parseArgs(["https://a.test"])).toMatchObject({ kind: "run", format: "json" });
	});

	it("rejects an unsupported format", () => {
		expect(parseArgs(["https://a.test", "--format=pretty"])).toEqual({
			kind: "error",
			message: "Unsupported format: pretty. Expected json or simple.",
		});
	});

	it("rejects an empty output file", () => {
		expect(parseArgs(["https://a.test", "--output="])).toEqual({
			kind: "error",
			message: "Missing value for --output.",
		});
	});

	it("rejects --browser without playwright", () => {
		expect(parseArgs(["--browser", "firefox", "https://a.test"])).toEqual({
			kind: "error",
			message: "--browser requires --engine playwright.",
		});
	});

	it("rejects a flag with no value", () => {
		expect(parseArgs(["https://a.test", "--engine"])).toEqual({
			kind: "error",
			message: "Missing value for --engine.",
		});
	});

	it("reports help for -h and --help", () => {
		expect(parseArgs(["-h"])).toEqual({ kind: "help" });
		expect(parseArgs(["https://example.com", "--help"])).toEqual({ kind: "help" });
	});

	it("rejects a missing url", () => {
		expect(parseArgs([])).toEqual({ kind: "error", message: "Missing <url>." });
	});

	it("rejects more than one url", () => {
		expect(parseArgs(["https://a.test", "https://b.test"])).toEqual({
			kind: "error",
			message: "Expected exactly one <url>.",
		});
	});

	it("rejects an unrecognised flag", () => {
		expect(parseArgs(["--json", "https://a.test"])).toEqual({
			kind: "error",
			message: "Unknown option: --json",
		});
	});

	it("rejects an unparseable url", () => {
		expect(parseArgs(["example.com"])).toEqual({
			kind: "error",
			message: "Not a valid URL: example.com",
		});
	});

	it("rejects a non-http protocol", () => {
		expect(parseArgs(["file:///etc/passwd"])).toEqual({
			kind: "error",
			message: "Unsupported protocol: file:",
		});
	});

	it("accepts a page load timeout and a limit on the whole run, in milliseconds", () => {
		expect(parseArgs(["https://a.test", "--timeout", "5000", "--max-duration=0"])).toMatchObject({
			kind: "run",
			timeout: 5000,
			maxDuration: 0,
		});
	});

	it("leaves the limits and the error-page switch unset unless given", () => {
		const parsed = parseArgs(["https://a.test"]);

		expect(parsed).not.toHaveProperty("timeout");
		expect(parsed).not.toHaveProperty("maxDuration");
		expect(parsed).not.toHaveProperty("ignoreHttpErrors");
	});

	it("rejects a limit that is not a whole number of milliseconds", () => {
		for (const value of ["soon", "-1", "1.5", "10s"]) {
			expect(parseArgs(["https://a.test", `--timeout=${value}`])).toEqual({
				kind: "error",
				message: `Invalid value for --timeout: ${value}. Expected a number of milliseconds.`,
			});
		}

		expect(parseArgs(["https://a.test", "--max-duration", "forever"])).toMatchObject({
			kind: "error",
		});
	});

	it("rejects a page load timeout of zero, which would wait forever", () => {
		expect(parseArgs(["https://a.test", "--timeout", "0"])).toMatchObject({ kind: "error" });
	});

	it("accepts --ignore-http-errors as a switch that takes no value", () => {
		expect(parseArgs(["--ignore-http-errors", "https://a.test"])).toMatchObject({
			kind: "run",
			url: "https://a.test/",
			ignoreHttpErrors: true,
		});
		expect(parseArgs(["https://a.test", "--ignore-http-errors=yes"])).toEqual({
			kind: "error",
			message: "--ignore-http-errors does not take a value.",
		});
	});

	it("collects --skip ids, comma-separated or repeated, without duplicates", () => {
		const ids = ["moving-content", "reflow", "text-spacing"];

		expect(
			parseArgs(["https://example.com", "--skip", "moving-content, reflow", "--skip=reflow"], ids),
		).toMatchObject({ kind: "run", skip: ["moving-content", "reflow"] });
		expect(parseArgs(["https://example.com"], ids)).not.toHaveProperty("skip");
	});

	it("rejects a --skip id that is not an audit, naming it", () => {
		const parsed = parseArgs(["https://example.com", "--skip", "reflow,refow"], ["reflow"]);

		expect(parsed).toEqual({
			kind: "error",
			message: "Invalid value for --skip: refow. Run with --list-audits for the ids it accepts.",
		});
		expect(parseArgs(["https://example.com", "--skip", ","], ["reflow"]).kind).toBe("error");
	});

	it("accepts one --explore selector", () => {
		expect(parseArgs(["https://example.com", "--explore", "#ship-toggle"])).toMatchObject({
			kind: "run",
			explore: "#ship-toggle",
		});
		expect(parseArgs(["https://example.com"])).not.toHaveProperty("explore");
	});

	it("rejects a second --explore selector", () => {
		expect(parseArgs(["https://example.com", "--explore", "#a", "--explore=#b"])).toEqual({
			kind: "error",
			message: "Only one --explore selector may be given.",
		});
	});

	it("rejects --explore when axe-core is skipped, whichever comes first", () => {
		const error = { kind: "error", message: "--explore needs axe-core. Remove it from --skip." };

		expect(
			parseArgs(["https://example.com", "--explore", "#a", "--skip", "reflow,axe-core"]),
		).toEqual(error);
		expect(parseArgs(["https://example.com", "--skip", "axe-core", "--explore", "#a"])).toEqual(
			error,
		);
	});

	it("rejects --explore when state-explorer is skipped, whichever comes first", () => {
		const error = {
			kind: "error",
			message: "--explore cannot be combined with skipping state-explorer. Remove one of them.",
		};

		expect(
			parseArgs(["https://example.com", "--explore", "#a", "--skip", "reflow,state-explorer"]),
		).toEqual(error);
		expect(
			parseArgs(["https://example.com", "--skip", "state-explorer", "--explore", "#a"]),
		).toEqual(error);
	});

	it("accepts --explore-auto with a number of controls", () => {
		expect(parseArgs(["https://example.com", "--explore-auto", "3"])).toMatchObject({
			kind: "run",
			exploreAuto: 3,
		});
		expect(parseArgs(["https://example.com"])).not.toHaveProperty("exploreAuto");
	});

	it.each(["0", "-1", "2.5", "abc"])("rejects --explore-auto %s", (value) => {
		expect(parseArgs(["https://example.com", "--explore-auto", value])).toEqual({
			kind: "error",
			message: "--explore-auto needs a whole number of controls, 1 or more.",
		});
	});

	it("rejects a second --explore-auto", () => {
		expect(parseArgs(["https://example.com", "--explore-auto", "2", "--explore-auto=3"])).toEqual({
			kind: "error",
			message: "Only one --explore-auto may be given.",
		});
	});

	it("rejects --explore-auto when axe-core or state-explorer is skipped", () => {
		expect(parseArgs(["https://example.com", "--explore-auto", "2", "--skip", "axe-core"])).toEqual(
			{ kind: "error", message: "--explore-auto needs axe-core. Remove it from --skip." },
		);
		expect(
			parseArgs(["https://example.com", "--skip", "state-explorer", "--explore-auto", "2"]),
		).toEqual({
			kind: "error",
			message:
				"--explore-auto cannot be combined with skipping state-explorer. Remove one of them.",
		});
	});

	it("accepts --explore with --explore-auto", () => {
		expect(
			parseArgs(["https://example.com", "--explore", "#ship-toggle", "--explore-auto", "2"]),
		).toMatchObject({ explore: "#ship-toggle", exploreAuto: 2 });
	});

	it("reports --list-audits without needing a url", () => {
		expect(parseArgs(["--list-audits"])).toEqual({ kind: "list-audits" });
	});
});
