import type { BrowserAdaptor, KeyName } from "@a11y-pulse/browser-adaptor";
import { asEvaluate } from "@a11y-pulse/integration-harness/fake-evaluate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeDialogFocus } from "./dialog-focus.js";
import type { DialogPosition } from "./page-scripts.js";

const INITIAL: DialogPosition = {
	status: "open",
	modality: "aria",
	target: { kind: "inside", selector: "#first" },
	token: 0,
	dismiss: false,
	triggerPresent: true,
};
const TIME_LIMIT_MS = 10_000;
const SLOW_KEY_MS = 1_000;
const DEADLINE_MS = 500;

async function observe(
	onKey: (key: KeyName, position: DialogPosition) => void,
	options: { escaped?: () => boolean; timeLimit?: number } = {},
) {
	const position = structuredClone(INITIAL);
	const keys: KeyName[] = [];
	const adaptor: BrowserAdaptor = {
		evaluate: asEvaluate(async (fn) => {
			if (fn.name === "dialogPositionScript") {
				return structuredClone(position);
			}
		}),
		pressKey: async (key) => {
			keys.push(key);
			onKey(key, position);
		},
		evaluateHandle: vi.fn(),
		disposeRef: vi.fn(),
		pressTab: vi.fn(),
		pressEnter: vi.fn(),
		screenshotClip: vi.fn(),
		ensureFocusReporting: vi.fn(),
	};

	const pending = observeDialogFocus(
		{
			adaptor,
			stashKey: "exploring",
			url: "https://example.test/",
			deadline: performance.now() + (options.timeLimit ?? TIME_LIMIT_MS),
			escaped: options.escaped ?? (() => false),
		},
		"#open",
		INITIAL,
	);
	await vi.runAllTimersAsync();

	return { result: await pending, keys };
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("interrupting modal keyboard observations", () => {
	it("does not mistake the same selector on fresh elements for a completed cycle", async () => {
		const { result, keys } = await observe((key, position) => {
			if (key === "Escape") {
				position.status = "closed";
				position.target = { kind: "trigger", selector: "#open" };
			}

			position.token++;
		});

		expect(result).toMatchObject({
			interrupted: "step-limit",
			forward: "incomplete",
			dismissedBy: "escape",
		});
		expect(keys.filter((key) => key === "Tab")).toHaveLength(32);
		expect(keys.at(-1)).toBe("Escape");
	});

	it("leaves an unfinished traversal inconclusive once the budget runs out", async () => {
		const { result, keys } = await observe(
			() => {
				vi.advanceTimersByTime(SLOW_KEY_MS);
			},
			{ timeLimit: DEADLINE_MS },
		);

		expect(result).toMatchObject({
			interrupted: "time-limit",
			forward: "incomplete",
			returnedTo: null,
		});
		expect(keys).toEqual(["Tab"]);
	});

	it("does not report a return destination when the budget expires during dismissal", async () => {
		const { result, keys } = await observe(
			(key, position) => {
				if (key === "Escape") {
					position.status = "closed";
					position.target = { kind: "document", selector: "body" };
				}
			},
			{ timeLimit: DEADLINE_MS },
		);

		expect(result).toMatchObject({
			interrupted: "time-limit",
			dismissedBy: "escape",
			returnedTo: null,
		});
		expect(keys).toEqual(["Tab", "Shift+Tab", "Escape"]);
	});

	it.each(["dialog-changed", "navigation", "focus-changed"] as const)(
		"presses nothing else after %s",
		async (status) => {
			const { result, keys } = await observe((_key, position) => {
				position.status = status;
			});

			expect(result.interrupted).toBe(status);
			expect(keys).toEqual(["Tab"]);
		},
	);

	it("stops after a popup escapes", async () => {
		let escaped = false;
		const { result, keys } = await observe(
			() => {
				escaped = true;
			},
			{ escaped: () => escaped },
		);

		expect(result.interrupted).toBe("popup-escaped");
		expect(keys).toEqual(["Tab"]);
	});

	it("preserves a partial observation after an adaptor failure", async () => {
		const { result } = await observe(() => {
			throw new Error("The browser disconnected");
		});

		expect(result).toMatchObject({
			interrupted: "error",
			entry: "immediate",
			forward: "incomplete",
		});
	});
});
