import {
	describeEachEngine,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import type { Result } from "axe-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runAllAudits } from "../../src/run-audits";
import { AUDIT_INCONCLUSIVE_TAG } from "../../src/to-axe/audit-output";
import { DISCLOSURE_OPERABILITY_AUDIT_ID } from "../../src/to-axe/disclosure-operability";
import { MOVING_CONTENT_AUDIT_ID } from "../../src/to-axe/moving-content";
import { STATE_EXPLORER_AUDIT_ID } from "../../src/to-axe/state-explorer";
import { adaptors } from "./helpers/adaptors";

let server: FixtureServer;

beforeAll(async () => {
	// The disclosure audit's own fixtures, so both suites operate the same page.
	server = await startFixtureServer(
		new URL("../../../disclosure-operability-audit/tests/integration/fixtures/", import.meta.url),
	);
});

afterAll(async () => {
	await server.close();
});

function entries(results: readonly Result[], id: string): Result[] {
	return results.filter((entry) => entry.id === id);
}

describeEachEngine(
	"runAllAudits on an accordion that keeps one item open (integration)",
	{ adaptor: adaptors, viewport: { width: 1280, height: 800 } },
	(engine) => {
		it("explores the collapsed items once the disclosure audit has put the accordion back", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/bootstrap-accordion.html`);

				const result = await runAllAudits(page.adaptor, {
					skip: [MOVING_CONTENT_AUDIT_ID],
					stateExplorer: { discover: {} },
				});
				const operated = entries(result.passes, DISCLOSURE_OPERABILITY_AUDIT_ID).flatMap(
					(entry) => entry.nodes,
				);
				const explorer = [...result.passes, ...result.incomplete].filter(
					(entry) => entry.id === STATE_EXPLORER_AUDIT_ID,
				);
				const explored = explorer
					.flatMap((entry) => entry.nodes)
					.map((node) => node.any[0]?.data.coverage);

				expect(entries(result.violations, DISCLOSURE_OPERABILITY_AUDIT_ID)).toEqual([]);
				expect(entries(result.incomplete, DISCLOSURE_OPERABILITY_AUDIT_ID)).toEqual([]);
				expect(operated.map((node) => [node.target, node.any[0]?.data.restored])).toEqual([
					[["#item-1"], true],
					[["#item-2"], true],
					[["#item-3"], true],
				]);

				expect(explorer.length).toBeGreaterThan(0);

				for (const entry of explorer) {
					expect(entry.tags).not.toContain(AUDIT_INCONCLUSIVE_TAG);
				}

				expect(explored).toEqual([
					expect.objectContaining({ selector: "#item-2", outcome: "explored" }),
					expect.objectContaining({ selector: "#item-3", outcome: "explored" }),
				]);

				// The explorer collapsed the first item as it opened each of the others, and put it back.
				expect(
					await page.adaptor.browser.evaluate(() =>
						Array.from(document.querySelectorAll(".accordion-button"), (button) =>
							button.getAttribute("aria-expanded"),
						),
					),
				).toEqual(["true", "false", "false"]);
			} finally {
				await page.close();
			}
		});
	},
);
