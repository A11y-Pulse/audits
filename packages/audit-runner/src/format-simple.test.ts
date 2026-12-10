import type { AxeResults, Result } from "axe-core";
import { describe, expect, it } from "vitest";
import { formatSimple } from "./format-simple.js";

function violation(overrides: Partial<Result>): Result {
	return {
		id: "region",
		impact: "moderate",
		help: "All page content should be contained by landmarks",
		description: "",
		helpUrl: "https://dequeuniversity.com/rules/axe/4.11/region",
		tags: [],
		nodes: [],
		...overrides,
	};
}

function results(violations: Result[], incomplete: Result[] = []): AxeResults {
	return {
		url: "https://a.test/",
		violations,
		passes: [],
		incomplete,
	} as unknown as AxeResults;
}

function nodesTargeting(...targets: string[]) {
	return targets.map((target) => ({ target: [target], html: "", any: [], all: [], none: [] }));
}

describe("formatSimple", () => {
	it("lists each failed audit with its targets", () => {
		const output = formatSimple(
			results([
				violation({
					id: "html-has-lang",
					impact: "serious",
					help: "Needs a lang",
					helpUrl: "",
					nodes: nodesTargeting("html"),
				}),
				violation({ nodes: nodesTargeting("h1", "p") }),
			]),
			false,
		);

		expect(output).toBe(
			[
				"✖ 2 failed audits on https://a.test/",
				"",
				"html-has-lang · serious",
				"  Needs a lang",
				"  › selector   html",
				"",
				"region · moderate",
				"  All page content should be contained by landmarks",
				"  › selector   h1",
				"  › selector   p",
				"  https://dequeuniversity.com/rules/axe/4.11/region",
			].join("\n"),
		);
	});

	it("truncates long target lists", () => {
		const output = formatSimple(
			results([violation({ nodes: nodesTargeting("a", "b", "c", "d", "e", "f", "g") })]),
			false,
		);

		expect(output).toContain("  › selector   e\n    … and 2 more\n");
		expect(output).not.toContain("selector   f");
	});

	it("joins selectors that cross iframes and shadow roots", () => {
		const nodes = [
			{ target: ["iframe", ["my-app", "button"]], html: "", any: [], all: [], none: [] },
		];
		const output = formatSimple(
			results([violation({ nodes } as unknown as Partial<Result>)]),
			false,
		);

		expect(output).toContain("  › selector   iframe ▸ my-app ▸ button\n");
	});

	it("shows each node's html beneath its selector, collapsed and shortened", () => {
		const nodes = [
			{ target: ["h1"], html: "<h1>\n\t\tWho Likes Dogs?</h1>", any: [], all: [], none: [] },
			{ target: ["p"], html: `<p>${"x".repeat(200)}</p>`, any: [], all: [], none: [] },
		];
		const output = formatSimple(results([violation({ nodes })]), false);

		expect(output).toContain("  › selector   h1\n    html       <h1> Who Likes Dogs?</h1>\n");
		expect(output).toContain(`  › selector   p\n    html       <p>${"x".repeat(96)}…\n`);
	});

	it("reports a clean page", () => {
		expect(formatSimple(results([]), false)).toBe("✔ No failed audits on https://a.test/");
	});

	it("lists a finding that needs review, naming the element and why, on a page with no failures", () => {
		const trap = violation({
			id: "keyboard-trap",
			impact: "serious",
			help: "Keyboard focus must be able to leave every component it can enter",
			helpUrl: "",
			nodes: [
				{
					target: ["#toolbar"],
					html: '<div id="toolbar">',
					any: [],
					all: [],
					none: [],
					failureSummary:
						"Focus cycled within 2 element(s) and did not leave via Tab or Escape.\nSecond line.",
				},
			],
		} as unknown as Partial<Result>);
		const output = formatSimple(results([], [trap]), false);
		const [failed, review] = output.split("⚠");

		expect(failed).toContain("✔ No failed audits on https://a.test/");
		expect(review).toContain("1 audit needs review");
		expect(review).toContain("keyboard-trap · serious");
		expect(review).toContain("  › selector   #toolbar\n");
		expect(review).toContain(
			"    why        Focus cycled within 2 element(s) and did not leave via",
		);
		expect(review).not.toContain("Second line.");
	});

	it("lists review findings after the failed audits, not among them", () => {
		const output = formatSimple(
			results(
				[violation({ id: "html-has-lang", nodes: nodesTargeting("html") })],
				[violation({ id: "focus-order", nodes: nodesTargeting("#jump") })],
			),
			false,
		);

		expect(output).toContain("✖ 1 failed audit on https://a.test/");
		expect(output.indexOf("html-has-lang")).toBeLessThan(output.indexOf("needs review"));
		expect(output.indexOf("needs review")).toBeLessThan(output.indexOf("focus-order"));
	});

	it("shows an audit that could not run, with the reason, since it has no element to name", () => {
		const failedAudit = violation({
			id: "reflow",
			impact: null,
			help: "Reflow could not be completed",
			description: "Reflow did not finish, so this page has not been checked by it: boom",
			helpUrl: "",
		});
		const output = formatSimple(results([], [failedAudit]), false);

		expect(output).toContain("1 audit needs review");
		expect(output).toContain("reflow\n  Reflow could not be completed");
		expect(output).toContain("this page has not been checked by it: boom");
	});

	it("explains a failed node with the first line of its summary, past axe-core's heading", () => {
		const nodes = [
			{
				target: ["img"],
				html: "<img>",
				any: [],
				all: [],
				none: [],
				failureSummary:
					"Fix any of the following:\n  Element does not have an alt attribute\n  aria-label attribute does not exist",
			},
		];
		const output = formatSimple(
			results([violation({ nodes } as unknown as Partial<Result>)]),
			false,
		);

		expect(output).toContain(
			"    why        Fix any of the following: Element does not have an alt attribute\n",
		);
		expect(output).not.toContain("aria-label attribute does not exist");
	});

	it("shows fewer elements for a review finding than for a failure", () => {
		const output = formatSimple(
			results([], [violation({ nodes: nodesTargeting("a", "b", "c", "d", "e") })]),
			false,
		);

		expect(output).toContain("selector   c\n    … and 2 more");
		expect(output).not.toContain("selector   d");
	});

	it("prints control characters from the page as visible escapes", () => {
		const nodes = [
			{
				target: ["#a\x1b]8;;https://evil.test\x07"],
				html: "<p>\x1b[2J</p>",
				failureSummary: "Fix this:\n\x1b[31mred",
				any: [],
				all: [],
				none: [],
			},
		];
		const output = formatSimple(results([violation({ nodes })]), false);

		expect(output).not.toContain("\x1b");
		expect(output).not.toContain("\x07");
		expect(output).toContain("#a\\x1b]8;;https://evil.test\\x07");
		expect(output).toContain("<p>\\x1b[2J</p>");
		expect(output).toContain("Fix this: \\x1b[31mred");
	});

	it("shows how to reach a node found in an opened state, beneath its selector", () => {
		const nodes = [
			{
				target: ["#postcode"],
				html: "<input>",
				any: [],
				all: [],
				none: [],
				reproduce: [
					{ action: "open", selector: "#ship-toggle", name: "Shipping", text: "Open Shipping." },
					{ action: "open", selector: "#more", name: "More", text: "Open More." },
				],
			},
		];
		const output = formatSimple(
			results([violation({ nodes } as unknown as Partial<Result>)]),
			false,
		);

		expect(output).toContain(
			"  › selector   #postcode\n    reproduce  Open Shipping. → Open More.\n    html       <input>\n",
		);
	});

	describe("telling apart controls with the same name", () => {
		function found(target: string, ...steps: [text: string, selector: string][]) {
			return {
				target: [target],
				html: "<input>",
				any: [],
				all: [],
				none: [],
				reproduce: steps.map(([text, selector]) => ({ action: "select", selector, text })),
			};
		}

		function format(violations: unknown[], review: unknown[] = []): string {
			return formatSimple(
				results(
					[violation({ id: "label", nodes: violations } as unknown as Partial<Result>)],
					review.length > 0
						? [violation({ id: "region", nodes: review } as unknown as Partial<Result>)]
						: [],
				),
				false,
			);
		}

		it("names the control of a step whose text another control's step shares, wherever it is printed", () => {
			const output = format(
				[found("#pills-email", ["Select the Profile tab.", "#pills-profile-tab"])],
				[
					found(
						"#tabs-email",
						["Open Settings.", "#settings"],
						["Select the Profile tab.", "#tabs-profile-tab"],
					),
				],
			);

			expect(output).toContain(
				"  › selector   #pills-email\n    reproduce  Select the Profile tab (#pills-profile-tab).\n",
			);
			expect(output).toContain(
				"  › selector   #tabs-email\n    reproduce  Open Settings. → Select the Profile tab (#tabs-profile-tab).\n",
			);
		});

		it("prints a step as it is when every step with its text opens the same control", () => {
			const output = format([
				found("#name", ["Open Details.", "#details"]),
				found("#email", ["Open Details.", "#details"]),
				found("#pills-email", ["Select the Profile tab.", "#pills-profile-tab"]),
				found("#tabs-email", ["Select the Profile tab.", "#tabs-profile-tab"]),
			]);

			expect(output).toContain("  › selector   #name\n    reproduce  Open Details.\n");
			expect(output).toContain("  › selector   #email\n    reproduce  Open Details.\n");
			// Beside them, the steps that share a text with another control's are told apart.
			expect(output).toContain("reproduce  Select the Profile tab (#pills-profile-tab).\n");
			expect(output).toContain("reproduce  Select the Profile tab (#tabs-profile-tab).\n");
		});

		it("only counts the steps it prints", () => {
			const shown = Array.from({ length: 5 }, (_, i) =>
				found(`#card-${i}-name`, ["Open Details.", "#card-1-details"]),
			);
			const output = format([
				...shown,
				found("#card-9-name", ["Open Details.", "#card-9-details"]),
			]);

			expect(output).toContain("  › selector   #card-0-name\n    reproduce  Open Details.\n");
			expect(output).not.toContain("#card-9");
		});

		it("keeps the line within its length when the selector is long", () => {
			const long = `#${"x".repeat(400)}`;
			const output = format([
				found("#a", ["Open Details.", long]),
				found("#b", ["Open Details.", "#short"]),
			]);
			const line = output.split("\n").find((text) => text.includes("reproduce  Open Details (#x"));

			expect(line).toBeDefined();
			expect(line!.replace("    reproduce  ", "")).toHaveLength(300);
			expect(line!.endsWith("…")).toBe(true);
		});
	});

	it("gives a state explorer run that stopped its reason on the why line", () => {
		const stopped = violation({
			id: "state-explorer",
			impact: "moderate",
			nodes: [
				{
					target: ["#ship-toggle"],
					html: "<button>",
					any: [],
					all: [],
					none: [],
					failureSummary: "Opening this control tried to send a POST request to /track.",
				},
			],
		} as unknown as Partial<Result>);
		const output = formatSimple(results([], [stopped]), false);

		expect(output).toContain(
			"  › selector   #ship-toggle\n    html       <button>\n    why        Opening this control tried to send a POST request to /track.\n",
		);
	});

	it("gives each state explorer control that needs review its own why line", () => {
		const control = (selector: string, failureSummary: string) => ({
			target: [selector],
			html: "<button>",
			any: [],
			all: [],
			none: [],
			failureSummary,
		});
		const review = violation({
			id: "state-explorer",
			impact: "moderate",
			nodes: [
				control("#sticky", "After restoration, these values still differed: aria-expanded."),
				control("#faq-q", "#sticky was not put back, so this control was not opened."),
			],
		} as unknown as Partial<Result>);
		const output = formatSimple(results([], [review]), false);

		expect(output).toContain(
			"  › selector   #sticky\n    html       <button>\n    why        After restoration, these values still differed: aria-expanded.\n",
		);
		expect(output).toContain(
			"  › selector   #faq-q\n    html       <button>\n    why        #sticky was not put back, so this control was not opened.\n",
		);
	});

	it("colours output only when asked", () => {
		const page = results([violation({ nodes: nodesTargeting("h1") })]);

		expect(formatSimple(page, false)).not.toContain("\x1b[");
		expect(formatSimple(page, true)).toContain("\x1b[");
	});
});
