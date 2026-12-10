import {
	type BrowserAdaptor,
	type InterceptedRequest,
	RequestBlockingUnavailableError,
} from "@a11y-pulse/browser-adaptor";
import { fakeStashAdaptor } from "@a11y-pulse/integration-harness/fake-stash-adaptor";
import { describe, expect, it } from "vitest";
import {
	type DisclosureOperabilityOptions,
	type DisclosureProbe,
	DocumentReplacedError,
	runDisclosureLoop,
	runDisclosureOperabilityAudit,
} from "./audit.js";
import {
	type CollectedTrigger,
	callDisclosureScript,
	type DisclosureCollection,
	type DisclosureReading,
	installDisclosureScript,
} from "./browser-scripts.js";
import { classifyTrigger } from "./classify.js";

const TIMEOUT = 100;

function trigger(overrides: Partial<CollectedTrigger> = {}): CollectedTrigger {
	return {
		html: '<button aria-expanded="false">',
		role: null,
		expanded: "false",
		hasControlled: true,
		inTabOrder: true,
		inComposite: false,
		spaceExpected: true,
		link: false,
		...overrides,
	};
}

/** One trigger as a fake page models it. Handlers mutate the state the probe reads back. */
type FakeTrigger = {
	open: boolean;
	/** `aria-expanded` follows `open` unless the page never updates it. */
	exposesState: boolean;
	/** Whether the panel is an `aria-controls` target, or only seen in the page-wide scan. */
	controlled: boolean;
	focusable: boolean;
	focused: boolean;
	connected: boolean;
	/** Elements that came and went by themselves since the trigger was begun. */
	noise: number;
	/**
	 * Focus is somewhere else and will not come back: what the trigger opened keeps it, as a
	 * dialog's focus trap does. The trigger cannot be focused and is not safe to click.
	 */
	trapped: boolean;
	/** Focusing the trigger works, but the page takes focus away again a moment later. */
	losesFocus: boolean;
	/** A modal dialog the trigger is not part of is on show. */
	behindModal: boolean;
	/** Clicks the browser delivered to the trigger: what a key press on a button produces. */
	clicks: number;
	/** Whether a transition is still playing. */
	settling: boolean;
	/** One the audit skipped: it can be collapsed by another trigger, but must never be operated. */
	skipped: boolean;
	blocked: DisclosureReading["blocked"];
	onKey?: (key: string, self: FakeTrigger) => void;
	onClick?: (self: FakeTrigger) => void;
	onHover?: (on: boolean, self: FakeTrigger) => void;
	onFocus?: (self: FakeTrigger) => void;
	onBlur?: (self: FakeTrigger) => void;
	/** Called on every read, to model changes that take time. */
	onRead?: (self: FakeTrigger, reads: number) => void;
};

function fake(overrides: Partial<FakeTrigger> = {}): FakeTrigger {
	return {
		open: false,
		exposesState: true,
		controlled: true,
		focusable: true,
		focused: false,
		connected: true,
		noise: 0,
		trapped: false,
		losesFocus: false,
		behindModal: false,
		clicks: 0,
		settling: false,
		skipped: false,
		blocked: { submits: 0, navigations: 0, requests: 0 },
		...overrides,
	};
}

const toggle = (self: FakeTrigger) => {
	self.open = !self.open;
};

/** A button: Enter and Space act only while it has focus, and both click it. */
function button(overrides: Partial<FakeTrigger> = {}): FakeTrigger {
	return fake({
		onKey: (key, self) => {
			if (self.focused && (key === "Enter" || key === "Space")) {
				self.clicks++;
				self.onClick?.(self);
			}
		},
		onClick: toggle,
		...overrides,
	});
}

function fakeProbe(triggers: FakeTrigger[]) {
	const log: string[] = [];
	/** Enter and Space presses that landed somewhere other than on the trigger. */
	const stray: string[] = [];
	/** The trigger with keyboard focus, where a key press lands. */
	let focused = 0;
	/** The other triggers that were expanded when the current one was begun. */
	let expandedAtBegin: number[] = [];
	let reads = 0;
	let replaced = false;

	const guard = () => {
		if (replaced) {
			throw new DocumentReplacedError();
		}
	};

	const collapsedSinceBegin = () =>
		expandedAtBegin.filter((index) => triggers[index]!.connected && !triggers[index]!.open);

	const read = (index: number): DisclosureReading => {
		guard();

		const self = triggers[index]!;

		self.onRead?.(self, ++reads);

		return {
			connected: self.connected,
			expanded: self.exposesState ? String(self.open) : "false",
			controlled: self.controlled ? self.open : null,
			appeared: (self.controlled ? 0 : Number(self.open)) + self.noise,
			// The panel of each other trigger that was open at begin and is closed now.
			disappeared: collapsedSinceBegin().length,
			focused: self.focused,
			settling: self.settling,
			clicks: self.clicks,
			collapsed: collapsedSinceBegin().length,
			blocked: { ...self.blocked },
		};
	};

	const probe: DisclosureProbe = {
		begin: async (index) => {
			focused = index;
			expandedAtBegin = triggers.flatMap((other, i) =>
				i !== index && other.connected && other.exposesState && other.open ? [i] : [],
			);
			reads = 0;
			triggers[index]!.clicks = 0;
			triggers[index]!.blocked = { submits: 0, navigations: 0, requests: 0 };
			log.push(`begin ${index}`);

			return read(index);
		},
		focus: async (index) => {
			guard();

			const self = triggers[index]!;

			if (self.focusable && !self.trapped && !self.focused) {
				for (const other of triggers) {
					if (other.focused) {
						other.focused = false;
						other.onBlur?.(other);
					}
				}

				self.focused = true;
				focused = index;
				self.onFocus?.(self);
			}

			return self.focused;
		},
		read: async (index) => read(index),
		ready: async (index, action) => {
			guard();

			const self = triggers[index]!;

			if (self.losesFocus) {
				self.focused = false;
			}

			if (!self.connected || self.trapped || self.behindModal) {
				return false;
			}

			return action === "key" ? self.focused : true;
		},
		collapsed: async () => {
			guard();

			return collapsedSinceBegin().map((index) => ({
				index,
				operable: !triggers[index]!.skipped,
				controlled: triggers[index]!.controlled ? true : null,
				selector: `#page-${index}`,
			}));
		},
		blur: async (index) => {
			const self = triggers[index]!;

			self.focused = false;
			self.onBlur?.(self);
			log.push("blur");
		},
		pressKey: async (key) => {
			guard();
			log.push(key);

			const target = triggers[focused]!;

			if (key !== "Escape" && !target.focused) {
				stray.push(key);
			}

			target.onKey?.(key, target);
		},
		click: async (index) => {
			guard();
			log.push("click");
			triggers[index]!.onClick?.(triggers[index]!);
		},
		hover: async (index, on) => {
			log.push(on ? "hover" : "unhover");
			triggers[index]!.onHover?.(on, triggers[index]!);
		},
		end: async (index) => {
			guard();
			log.push(`end ${index}`);
		},
		sleep: async () => {},
	};

	return {
		probe,
		log,
		stray,
		replace: () => {
			replaced = true;
		},
	};
}

async function exercise(model: FakeTrigger, collected: Partial<CollectedTrigger> = {}) {
	const page = fakeProbe([model]);
	const { exercised, stopped } = await runDisclosureLoop(page.probe, [trigger(collected)], TIMEOUT);

	return { ...exercised[0]!, stopped, log: page.log, stray: page.stray };
}

describe("runDisclosureLoop", () => {
	it("presses Enter then Space, closing the trigger with the same key after each", async () => {
		const model = button();
		const { observation, keysTried, log } = await exercise(model);

		expect(keysTried).toEqual(["Enter", "Space"]);
		expect(log).toEqual(["begin 0", "Enter", "Enter", "Space", "Space", "end 0"]);
		expect(observation.attempts).toEqual([
			{
				key: "Enter",
				expandedBefore: "false",
				expandedAfter: "true",
				contentChanged: true,
				restoredBy: "Enter",
				requestBlocked: false,
			},
			{
				key: "Space",
				expandedBefore: "false",
				expandedAfter: "true",
				contentChanged: true,
				restoredBy: "Space",
				requestBlocked: false,
			},
		]);
		expect(observation).toMatchObject({
			focusable: true,
			openedOnFocus: null,
			pointer: { click: null, hover: null },
			restored: true,
		});
		expect(model.open).toBe(false);
	});

	it("sends a native link Enter only", async () => {
		const { keysTried } = await exercise(button(), { link: true, spaceExpected: false });

		expect(keysTried).toEqual(["Enter"]);
	});

	it("closes a popup that took focus with Escape, before pressing the key into it", async () => {
		const model = button({
			onClick: (self) => {
				self.open = true;
				self.focused = false;
			},
			onKey: (key, self) => {
				if (key === "Escape") {
					self.open = false;
				} else if (self.focused) {
					self.onClick?.(self);
				}
			},
		});
		const { observation, log } = await exercise(model);

		expect(log).toEqual(["begin 0", "Enter", "Escape", "Space", "Escape", "end 0"]);
		expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual(["Escape", "Escape"]);
		expect(observation.restored).toBe(true);
	});

	it("tries a click and then a hover only when no key changed anything", async () => {
		const { observation, log } = await exercise(fake());

		expect(log).toEqual(["begin 0", "Enter", "Space", "click", "hover", "unhover", "end 0"]);
		expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual([null, null]);
		expect(observation.pointer).toEqual({ click: false, hover: false });
	});

	it("records that a click operates what the keys do not, and clicks again to close it", async () => {
		const model = fake({ onClick: toggle });
		const { observation, log } = await exercise(model);

		expect(log).toEqual(["begin 0", "Enter", "Space", "click", "click", "end 0"]);
		expect(observation.pointer).toEqual({ click: true, hover: null });
		expect(observation.restored).toBe(true);
		expect(model.open).toBe(false);
	});

	it("records a hover-only trigger and lets the pointer leaving close it", async () => {
		const model = fake({
			onHover: (on, self) => {
				self.open = on;
			},
		});
		const { observation, log } = await exercise(model);

		expect(log.slice(3)).toEqual(["click", "hover", "unhover", "end 0"]);
		expect(observation.pointer).toEqual({ click: false, hover: true });
		expect(observation.restored).toBe(true);
	});

	it("goes straight to the pointer when the trigger cannot take focus", async () => {
		const { observation, keysTried, log } = await exercise(
			fake({ focusable: false, onClick: toggle }),
		);

		expect(keysTried).toEqual([]);
		expect(log).toEqual(["begin 0", "click", "click", "end 0"]);
		expect(observation).toMatchObject({ focusable: false, pointer: { click: true, hover: null } });
	});

	it("stops pressing keys on a trigger it could not close, and says the page was left changed", async () => {
		const model = button({
			onClick: (self) => {
				self.open = true;
			},
		});
		const { observation, keysTried, log } = await exercise(model);

		expect(keysTried).toEqual(["Enter"]);
		// The same key, Escape and a click are each tried once.
		expect(log).toEqual(["begin 0", "Enter", "Enter", "Escape", "click", "end 0"]);
		expect(observation.attempts[0]?.restoredBy).toBeNull();
		expect(observation.restored).toBe(false);
		expect(observation.pointer).toEqual({ click: null, hover: null });
	});

	it("presses only Escape once what the trigger opened has taken focus for good", async () => {
		// A dialog with a focus trap: it ignores Escape, and focus cannot be put back on the trigger.
		const model = button({
			onClick: (self) => {
				self.open = true;
				self.focused = false;
				self.trapped = true;
			},
		});
		const { observation, keysTried, log, stray } = await exercise(model);

		// No second Enter, no Space and no click: each would have landed in the dialog.
		expect(log).toEqual(["begin 0", "Enter", "Escape", "end 0"]);
		expect(stray).toEqual([]);
		expect(keysTried).toEqual(["Enter"]);
		expect(observation.attempts[0]?.restoredBy).toBeNull();
		expect(observation.restored).toBe(false);
		expect(observation.pointer).toEqual({ click: null, hover: null });
	});

	it("does not click a trigger that cannot take focus once a popup has taken it", async () => {
		const model = fake({
			focusable: false,
			onClick: (self) => {
				self.open = true;
				self.trapped = true;
			},
		});
		const { observation, log } = await exercise(model);

		expect(log).toEqual(["begin 0", "click", "Escape", "end 0"]);
		expect(observation.pointer).toEqual({ click: true, hover: null });
		expect(observation.restored).toBe(false);
	});

	it("presses no key at all when the page takes focus off the trigger again", async () => {
		const model = button({ losesFocus: true });
		const { observation, keysTried, log, stray } = await exercise(model);

		expect(log).toEqual(["begin 0", "end 0"]);
		expect(stray).toEqual([]);
		expect(keysTried).toEqual([]);
		expect(observation).toMatchObject({ focusable: true, restored: true });
		expect(model.open).toBe(false);
	});

	it("presses no key and makes no click while a modal dialog is on show", async () => {
		const { observation, keysTried, log } = await exercise(button({ behindModal: true }));

		expect(log).toEqual(["begin 0", "end 0"]);
		expect(keysTried).toEqual([]);
		expect(observation.pointer).toEqual({ click: null, hover: null });
	});

	it("runs a handler with no visible effect once: no second key and no scripted click", async () => {
		let calls = 0;
		const model = button({
			onClick: () => {
				calls++;
			},
		});
		const { observation, keysTried, log } = await exercise(model);

		expect(calls).toBe(1);
		expect(keysTried).toEqual(["Enter"]);
		expect(log).toEqual(["begin 0", "Enter", "hover", "unhover", "end 0"]);
		// What a click does is already known, so it is recorded without clicking.
		expect(observation.pointer).toEqual({ click: false, hover: false });
		expect(observation.restored).toBe(true);
	});

	it("gives a handler that ran time to act before deciding the key did nothing", async () => {
		// The toggle lands well after the activation timeout, as a panel built on demand does.
		let due: number | null = null;
		let reads = 0;
		const model = button({
			onClick: () => {
				due = reads + 12;
			},
			onRead: (self) => {
				reads++;

				if (due !== null && reads >= due) {
					due = null;
					self.open = !self.open;
				}
			},
		});
		const { observation, log } = await exercise(model);

		expect(log).toEqual(["begin 0", "Enter", "Enter", "Space", "Space", "end 0"]);
		expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual(["Enter", "Space"]);
		expect(observation.pointer).toEqual({ click: null, hover: null });
		expect(model.open).toBe(false);
	});

	it("waits out a transition during which the trigger ignores input", async () => {
		let ignored = 0;
		let playing = 0;
		const model = button({
			onClick: (self) => {
				if (self.settling) {
					ignored++;
					return;
				}

				self.open = !self.open;
				self.settling = true;
				playing = 6;
			},
			onRead: (self) => {
				if (self.settling && --playing <= 0) {
					self.settling = false;
				}
			},
		});
		const { observation } = await exercise(model);

		expect(ignored).toBe(0);
		expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual(["Enter", "Space"]);
		expect(observation.restored).toBe(true);
		expect(model.open).toBe(false);
	});

	it("stops operating a trigger that tried to submit a form, and says so", async () => {
		const model = button({
			onClick: (self) => {
				self.blocked.submits++;
			},
		});
		const { observation, keysTried, log } = await exercise(model);

		expect(keysTried).toEqual(["Enter"]);
		expect(log).toEqual(["begin 0", "Enter", "end 0"]);
		expect(observation.blocked).toEqual({
			submit: true,
			navigation: false,
			request: false,
			escaped: false,
		});
		expect(observation.pointer).toEqual({ click: null, hover: null });
	});

	it("stops operating a trigger that tried to leave the page, and says so", async () => {
		const model = button({
			onClick: (self) => {
				self.blocked.navigations++;
			},
		});
		const { observation, keysTried, log } = await exercise(model);

		expect(keysTried).toEqual(["Enter"]);
		expect(log).toEqual(["begin 0", "Enter", "end 0"]);
		expect(observation.blocked).toEqual({
			submit: false,
			navigation: true,
			request: false,
			escaped: false,
		});
	});

	it("puts back a change that arrives after the audit stopped waiting for it", async () => {
		// A key handler that is not a click, and opens the panel long after the timeout.
		let due: number | null = null;
		let reads = 0;
		const model = fake({
			onKey: (key, self) => {
				if (key === "Escape") {
					self.open = false;
				} else if (key === "Space" && self.focused) {
					due = reads + 14;
				}
			},
			onRead: (self) => {
				reads++;

				if (due !== null && reads >= due) {
					due = null;
					self.open = true;
				}
			},
		});
		const { observation } = await exercise(model);

		expect(observation.restored).toBe(true);
		expect(model.open).toBe(false);
	});

	it("notes a popup only a click closes", async () => {
		const model = fake({
			onKey: (key, self) => {
				if (key !== "Escape") {
					self.open = true;
				}
			},
			onClick: (self) => {
				self.open = false;
			},
		});
		const { observation } = await exercise(model);

		expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual(["click", "click"]);
		expect(observation.restored).toBe(true);
	});

	it("records a trigger that opens on focus, blurs it to close it and presses nothing", async () => {
		const model = button({
			onFocus: (self) => {
				self.open = true;
			},
			onBlur: (self) => {
				self.open = false;
			},
		});
		const { observation, keysTried, log } = await exercise(model);

		expect(keysTried).toEqual([]);
		expect(log).toEqual(["begin 0", "blur", "end 0"]);
		expect(observation.openedOnFocus).toEqual({ expandedChanged: true });
		expect(observation.restored).toBe(true);
	});

	it("waits for a panel that appears after the state has flipped", async () => {
		let shown = false;
		let readsWhileOpen = 0;
		const model = button({
			controlled: false,
			onClick: toggle,
			onRead: (self) => {
				// The panel only joins the page a few reads after the state has flipped.
				readsWhileOpen = self.open ? readsWhileOpen + 1 : 0;
				shown = readsWhileOpen > 2;
			},
		});
		const page = fakeProbe([model]);
		const read = page.probe.read;

		page.probe.read = async (index) => {
			const reading = await read(index);

			return { ...reading, appeared: shown ? 1 : 0 };
		};

		const { exercised } = await runDisclosureLoop(page.probe, [trigger()], TIMEOUT);

		expect(exercised[0]?.observation.attempts[0]).toMatchObject({
			expandedAfter: "true",
			contentChanged: true,
		});
	});

	it("ignores page-wide changes on a page that changes by itself", async () => {
		// A carousel keeps adding elements; the trigger's own panel is only seen page-wide.
		const model = button({
			controlled: false,
			exposesState: false,
			onRead: (self) => {
				self.noise++;
			},
		});
		const { observation, keysTried } = await exercise(model);

		// Enter clicked the button and nothing that can be trusted changed, so Space is not pressed.
		expect(keysTried).toEqual(["Enter"]);
		expect(observation.attempts.map(({ contentChanged }) => contentChanged)).toEqual([false]);
	});

	it("marks a trigger that leaves the document, presses Escape and moves on", async () => {
		const first = button({
			onClick: (self) => {
				self.connected = false;
			},
		});
		const page = fakeProbe([first, button()]);
		const { exercised, stopped } = await runDisclosureLoop(
			page.probe,
			[trigger(), trigger()],
			TIMEOUT,
		);

		expect(stopped).toBeNull();
		expect(exercised[0]?.observation).toMatchObject({ removed: true, navigated: false });
		expect(exercised[0]?.keysTried).toEqual(["Enter"]);
		expect(page.log.slice(0, 5)).toEqual(["begin 0", "Enter", "Escape", "end 0", "begin 1"]);
		expect(exercised[1]?.observation).toMatchObject({ removed: false, restored: true });
	});

	it("stops the loop when the document is replaced, without touching the page again", async () => {
		const page = fakeProbe([button({ onClick: () => page.replace() }), button()]);
		const { exercised, stopped } = await runDisclosureLoop(
			page.probe,
			[trigger(), trigger()],
			TIMEOUT,
		);

		expect(stopped).toBe("navigated");
		expect(exercised).toHaveLength(1);
		expect(exercised[0]?.observation).toMatchObject({ navigated: true });
		expect(page.log).toEqual(["begin 0", "Enter"]);
	});
});

/** Buttons of one accordion that keeps a single item open: opening one closes the others. */
function accordion(items: FakeTrigger[]): FakeTrigger[] {
	for (const item of items) {
		item.onClick = (self) => {
			for (const other of items) {
				if (!self.open && other !== self) {
					other.open = false;
				}
			}

			self.open = !self.open;
		};
	}

	return items;
}

describe("runDisclosureLoop on triggers that collapse each other", () => {
	it("expands again the item that opening another collapsed, and passes every item", async () => {
		const items = accordion([button({ open: true }), button(), button()]);
		const page = fakeProbe(items);
		const { exercised } = await runDisclosureLoop(
			page.probe,
			[trigger({ expanded: "true" }), trigger(), trigger()],
			TIMEOUT,
		);

		for (const { observation, leftCollapsed } of exercised) {
			expect(observation.attempts.map(({ restoredBy }) => restoredBy)).toEqual(["Enter", "Space"]);
			expect(observation.restored).toBe(true);
			expect(leftCollapsed).toEqual([]);
			expect(classifyTrigger(observation)).toEqual({ verdict: null, signals: [] });
		}

		// The first item is pressed again after each key on the second and third, and nothing is
		// clicked: a click would only have opened the item being put back again.
		expect(page.log.slice(page.log.indexOf("begin 1"))).toEqual([
			"begin 1",
			"Enter",
			"Enter",
			"Enter",
			"Space",
			"Space",
			"Enter",
			"end 1",
			"begin 2",
			"Enter",
			"Enter",
			"Enter",
			"Space",
			"Space",
			"Enter",
			"end 2",
		]);
		expect(items.map(({ open }) => open)).toEqual([true, false, false]);
	});

	it("expands it again on a page that changes by itself, where only the trigger itself is trusted", async () => {
		const ticker = (self: FakeTrigger) => {
			self.noise++;
		};
		const items = accordion([button({ open: true, onRead: ticker }), button({ onRead: ticker })]);
		const { exercised } = await runDisclosureLoop(
			fakeProbe(items).probe,
			[trigger({ expanded: "true" }), trigger()],
			TIMEOUT,
		);

		expect(exercised[1]?.observation.restored).toBe(true);
		expect(exercised[1]?.leftCollapsed).toEqual([]);
		expect(items.map(({ open }) => open)).toEqual([true, false]);
	});

	it("waits for every panel to stop moving before expanding the other item again", async () => {
		// Each panel animates for a few reads, and a click while any of them does is ignored.
		let ignored = 0;
		const playing = new Map<FakeTrigger, number>();
		const items = accordion([button({ open: true }), button()]);

		for (const item of items) {
			const toggle = item.onClick!;

			item.onClick = (self) => {
				if (items.some((other) => other.settling)) {
					ignored++;
					return;
				}

				const before = items.map(({ open }) => open);

				toggle(self);

				for (const [i, other] of items.entries()) {
					if (other.open !== before[i]) {
						other.settling = true;
						playing.set(other, 6);
					}
				}
			};
			item.onRead = () => {
				for (const [other, left] of playing) {
					other.settling = left > 1;
					playing.set(other, left - 1);
				}
			};
		}

		const { exercised } = await runDisclosureLoop(
			fakeProbe(items).probe,
			[trigger({ expanded: "true" }), trigger()],
			TIMEOUT,
		);

		expect(ignored).toBe(0);
		expect(exercised[1]?.leftCollapsed).toEqual([]);
		expect(items.map(({ open }) => open)).toEqual([true, false]);
	});

	it("names an item it could not expand again, and judges the one it operated as if it had not collapsed it", async () => {
		// Opening a later step locks the open one shut. Its own button still opens and closes it.
		const locked = new Set<FakeTrigger>();
		const steps = [button({ open: true }), button()];

		steps[0]!.onClick = (self) => {
			if (!locked.has(self)) {
				self.open = !self.open;
			}
		};
		steps[1]!.onClick = (self) => {
			if (!self.open && steps[0]!.open) {
				steps[0]!.open = false;
				locked.add(steps[0]!);
			}

			self.open = !self.open;
		};

		const page = fakeProbe(steps);
		const { exercised } = await runDisclosureLoop(
			page.probe,
			[trigger({ expanded: "true" }), trigger()],
			TIMEOUT,
		);
		const delivery = exercised[1]!;
		const alone = await exercise(button());

		expect(delivery.leftCollapsed).toEqual([{ index: 0, selector: "#page-0" }]);
		expect(delivery.observation.restored).toBe(true);
		expect(delivery.observation.attempts).toEqual(alone.observation.attempts);
		expect(classifyTrigger(delivery.observation)).toEqual(classifyTrigger(alone.observation));
		// The step is pressed once, with Escape and a click, and the second key does not try again.
		// The operated step is never clicked open again.
		expect(page.log.slice(page.log.indexOf("begin 1"))).toEqual([
			"begin 1",
			"Enter",
			"Enter",
			"Enter",
			"Escape",
			"click",
			"Space",
			"Space",
			"end 1",
		]);
		expect(steps.map(({ open }) => open)).toEqual([false, false]);
	});

	it("does not name an item that came back after the audit gave up on it", async () => {
		// The first item's handler runs, but the page only shows it open on its next render, which
		// comes after the audit has stopped waiting for it.
		let rendering = false;
		const items = accordion([button({ open: true }), button()]);
		const toggle = items[0]!.onClick!;

		items[0]!.onClick = () => {
			rendering = true;
		};
		items[1]!.onRead = () => {
			if (rendering) {
				rendering = false;
				toggle(items[0]!);
			}
		};

		const { exercised } = await runDisclosureLoop(
			fakeProbe(items).probe,
			[trigger({ expanded: "true" }), trigger({ link: true, spaceExpected: false })],
			TIMEOUT,
		);

		expect(exercised[1]?.leftCollapsed).toEqual([]);
		expect(exercised[1]?.observation.restored).toBe(true);
		expect(items.map(({ open }) => open)).toEqual([true, false]);
	});

	it("never operates a trigger it skipped that another collapsed, and names it", async () => {
		let touched = 0;
		const skipped = button({
			open: true,
			skipped: true,
			onKey: () => {
				touched++;
			},
			onClick: () => {
				touched++;
			},
		});
		const opener = button({
			onClick: (self) => {
				skipped.open = false;
				self.open = !self.open;
			},
		});
		const { exercised } = await runDisclosureLoop(
			fakeProbe([opener, skipped]).probe,
			[trigger()],
			TIMEOUT,
		);

		expect(touched).toBe(0);
		expect(exercised[0]?.leftCollapsed).toEqual([{ index: 1, selector: "#page-1" }]);
		expect(exercised[0]?.observation.restored).toBe(true);
		expect(skipped.open).toBe(false);
	});

	it("expands again a trigger past the sample, which the audit could have operated", async () => {
		const items = accordion([button(), button({ open: true })]);
		const { exercised } = await runDisclosureLoop(fakeProbe(items).probe, [trigger()], TIMEOUT);

		expect(exercised[0]?.leftCollapsed).toEqual([]);
		expect(items.map(({ open }) => open)).toEqual([false, true]);
	});

	it("asks nothing more of a page where operating a trigger collapses nothing", async () => {
		const page = fakeProbe([button({ open: true }), button()]);
		let asked = 0;
		const collapsed = page.probe.collapsed;

		page.probe.collapsed = (index) => {
			asked++;

			return collapsed(index);
		};

		await runDisclosureLoop(page.probe, [trigger({ expanded: "true" }), trigger()], TIMEOUT);

		expect(asked).toBe(0);
	});
});

describe("runDisclosureOperabilityAudit", () => {
	function fakePage(collection: DisclosureCollection) {
		return fakeStashAdaptor(installDisclosureScript, collection, "trigger");
	}

	it("rejects a risky-name pattern that is not a valid expression before touching the page", async () => {
		const page = fakePage({ triggers: [], skipped: [], skippedTotal: 0, eligible: 0 });

		await expect(
			runDisclosureOperabilityAudit(page.adaptor, { riskyNamePattern: "(" }),
		).rejects.toThrow(SyntaxError);
	});

	it("returns an empty result when the page has no triggers", async () => {
		const page = fakePage({ triggers: [], skipped: [], skippedTotal: 0, eligible: 0 });

		expect(await runDisclosureOperabilityAudit(page.adaptor)).toEqual({
			failed: [],
			needsReview: [],
			passed: [],
			skipped: [],
			stopped: null,
			requestBlocking: "unavailable",
			summary: { checked: 0, failed: 0, needsReview: 0, passed: 0, skipped: 0, unchecked: 0 },
		});
		expect(page.released()).toBe(true);
	});

	it("lists skipped triggers with their reason and counts those past the list", async () => {
		const page = fakePage({
			triggers: [],
			skipped: [
				{ html: '<a href="/shop" aria-expanded="false">Shop</a>', reason: "navigating-link" },
				{ html: '<button aria-expanded="false">Send</button>', reason: "submits-form" },
			],
			skippedTotal: 14,
			eligible: 0,
		});
		const result = await runDisclosureOperabilityAudit(page.adaptor);

		expect(result.skipped).toEqual([
			{
				selector: "#trigger-0",
				html: '<a href="/shop" aria-expanded="false">',
				reason: "navigating-link",
			},
			{ selector: "#trigger-1", html: '<button aria-expanded="false">', reason: "submits-form" },
		]);
		expect(result.summary).toMatchObject({ checked: 0, skipped: 14 });
	});
});

describe("runDisclosureOperabilityAudit with request blocking", () => {
	const ACTIVATION_TIMEOUT_MS = 25;
	const POST: InterceptedRequest = {
		method: "POST",
		url: "https://shop.test/track",
		navigation: false,
	};
	const ESCAPED: InterceptedRequest = {
		method: "GET",
		url: "about:blank",
		navigation: false,
		popup: true,
		prevented: false,
	};
	const NAVIGATION: InterceptedRequest = {
		method: "GET",
		url: "https://shop.test/other.html",
		navigation: true,
	};

	type Blocking = "held" | "missing" | "declined" | "broken";

	/**
	 * A page whose triggers are `models`, driven through the adaptor as the real audit drives it.
	 * `report` stands for the network layer stopping a request. Only the first `operated` are
	 * operated; the rest are there to be collapsed.
	 */
	function blockingPage(
		models: FakeTrigger[],
		blocking: Blocking = "held",
		operated = models.length,
	) {
		const page = fakeProbe(models);
		const collection: DisclosureCollection = {
			triggers: models.slice(0, operated).map(() => trigger()),
			skipped: [],
			skippedTotal: 0,
			eligible: operated,
		};
		const stash = fakeStashAdaptor(installDisclosureScript, collection, "trigger");
		const calls: string[] = [];
		let onBlocked: ((request: InterceptedRequest) => void) | null = null;

		const api = { ...page.probe } as unknown as Record<string, (...args: unknown[]) => unknown>;

		const evaluate = (async (fn: unknown, ...args: unknown[]) => {
			if (fn === installDisclosureScript) {
				calls.push("install");
			}

			if (fn !== callDisclosureScript) {
				return (stash.adaptor.evaluate as (...all: unknown[]) => Promise<unknown>)(fn, ...args);
			}

			const [, method, ...rest] = args as [string, string, ...unknown[]];

			if (method === "finish") {
				calls.push("finish");

				return null;
			}

			return (await api[method]!(...rest)) ?? null;
		}) as BrowserAdaptor["evaluate"];

		const blockRequests: BrowserAdaptor["blockRequests"] = async (_filter, report) => {
			calls.push("block");

			if (blocking === "declined") {
				throw new RequestBlockingUnavailableError();
			}

			if (blocking === "broken") {
				throw new Error("interception failed");
			}

			onBlocked = report;

			return async () => {
				calls.push("release");
				onBlocked = null;
			};
		};

		const adaptor: BrowserAdaptor = {
			...stash.adaptor,
			evaluate,
			pressKey: (key) => page.probe.pressKey(key as "Enter"),
			...(blocking === "missing" ? {} : { blockRequests }),
		};

		return {
			adaptor,
			calls,
			fake: page,
			log: page.log,
			report: (request: InterceptedRequest) => onBlocked?.(request),
			run: (options: DisclosureOperabilityOptions = {}) =>
				runDisclosureOperabilityAudit(adaptor, {
					activationTimeout: ACTIVATION_TIMEOUT_MS,
					...options,
				}),
		};
	}

	it("blocks before installing", async () => {
		const page = blockingPage([button()]);
		const result = await page.run();

		expect(page.calls.slice(0, 2)).toEqual(["block", "install"]);
		expect(result.requestBlocking).toBe("held");
	});

	it("releases once on every path, a thrown error included", async () => {
		const page = blockingPage([button()]);

		await page.run();

		expect(page.calls.filter((call) => call === "release")).toHaveLength(1);
		expect(page.calls.slice(-2)).toEqual(["finish", "release"]);

		const broken = blockingPage([button()]);

		broken.adaptor.pressKey = async () => {
			throw new Error("keyboard unplugged");
		};

		await expect(broken.run()).rejects.toThrow("keyboard unplugged");
		expect(broken.calls.filter((call) => call === "release")).toHaveLength(1);
		expect(broken.calls.slice(-2)).toEqual(["finish", "release"]);
	});

	it("keeps blocking until focus and scrolling are put back, and releases even if that fails", async () => {
		const page = blockingPage([button()]);
		const evaluate = page.adaptor.evaluate;

		page.adaptor.evaluate = (async (fn: unknown, ...args: unknown[]) => {
			if (fn === callDisclosureScript && args[1] === "finish") {
				page.calls.push("finish");
				throw new Error("page crashed");
			}

			return (evaluate as (...all: unknown[]) => Promise<unknown>)(fn, ...args);
		}) as BrowserAdaptor["evaluate"];

		await page.run();

		expect(page.calls.slice(-2)).toEqual(["finish", "release"]);
	});

	it("releases once when a trigger replaced the document, without finishing", async () => {
		const page = blockingPage([button({ onClick: () => fakePage.replace() }), button()]);
		const fakePage = page.fake;
		const result = await page.run();

		expect(result.stopped).toBe("navigated");
		expect(page.calls.filter((call) => call === "release")).toHaveLength(1);
		expect(page.calls).not.toContain("finish");
	});

	it("attributes a blocked request to the trigger being operated", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const posting = button({
			onClick: (self) => {
				toggle(self);
				page?.report(POST);
			},
		});

		page = blockingPage([button(), posting]);
		const result = await page.run();

		expect(result.passed.map(({ blockedRequest }) => blockedRequest)).toEqual([null, POST]);
		expect(result.passed[1]?.signals).toEqual([]);
	});

	it("treats a navigation the network stopped as a blocked navigation", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const navigating = button({
			onClick: () => {
				page?.report(NAVIGATION);
			},
		});

		page = blockingPage([navigating]);
		const result = await page.run();

		expect(page.log).toEqual(["begin 0", "Enter", "end 0"]);
		expect(result.stopped).toBeNull();
		expect(result.needsReview).toHaveLength(1);
		expect(result.needsReview[0]).toMatchObject({
			signals: ["navigation-blocked"],
			keysTried: ["Enter"],
			pointer: { click: null, hover: null },
			blockedRequest: NAVIGATION,
		});
	});

	it("keeps trying keys after a blocked POST", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const posting = button({
			onClick: (self) => {
				toggle(self);
				page?.report(POST);
			},
		});

		page = blockingPage([posting]);
		const result = await page.run();

		expect(result.passed).toHaveLength(1);
		expect(result.passed[0]).toMatchObject({ keysTried: ["Enter", "Space"], blockedRequest: POST });
	});

	it("records which key press had a request blocked, and sends a keyboard that needs it for review", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const keysPost = fake({
			onKey: (key, self) => {
				if (self.focused && (key === "Enter" || key === "Space")) {
					page?.report(POST);
				}
			},
			onClick: toggle,
		});

		page = blockingPage([keysPost]);
		const result = await page.run();

		expect(result.failed).toEqual([]);
		expect(result.needsReview[0]).toMatchObject({
			signals: ["request-blocked"],
			pointer: { click: true },
			blockedRequest: POST,
		});
		expect(result.needsReview[0]?.attempts.map(({ requestBlocked }) => requestBlocked)).toEqual([
			true,
			true,
		]);
	});

	it("sends a trigger whose window the adaptor could not stop for review, pressing no more keys", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const opening = button({
			onClick: (self) => {
				toggle(self);

				if (self.open) {
					page?.report(ESCAPED);
				}
			},
		});

		page = blockingPage([opening, button()]);
		const result = await page.run();

		expect(result.stopped).toBeNull();
		expect(result.passed).toHaveLength(1);
		expect(result.needsReview).toHaveLength(1);
		expect(result.needsReview[0]).toMatchObject({
			signals: ["popup-escaped"],
			keysTried: ["Enter"],
			restored: true,
			blockedRequest: ESCAPED,
		});
	});

	it("keeps counting a window the adaptor stopped as a blocked request", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const opening = button({
			onClick: (self) => {
				toggle(self);
				page?.report({ ...ESCAPED, prevented: true });
			},
		});

		page = blockingPage([opening]);
		const result = await page.run();

		expect(result.passed).toHaveLength(1);
		expect(result.passed[0]?.keysTried).toEqual(["Enter", "Space"]);
	});

	it("stops operating triggers once a window escaped, when blocking is required", async () => {
		let page: ReturnType<typeof blockingPage> | null = null;
		const opening = button({
			onClick: (self) => {
				toggle(self);

				if (self.open) {
					page?.report(ESCAPED);
				}
			},
		});

		page = blockingPage([opening, button()], "held");
		const result = await page.run({ requireRequestBlocking: true });

		expect(page.log).not.toContain("begin 1");
		expect(result).toMatchObject({
			passed: [],
			stopped: "popup-escaped",
			requestBlocking: "held",
			summary: { checked: 1, needsReview: 1, unchecked: 1 },
		});
		expect(result.needsReview[0]?.signals).toEqual(["popup-escaped"]);
		expect(page.calls.slice(-2)).toEqual(["finish", "release"]);
	});

	it("runs as before when blocking is unavailable", async () => {
		for (const blocking of ["declined", "missing"] as const) {
			const page = blockingPage([button(), button()], blocking);
			const result = await page.run();

			expect(result.requestBlocking).toBe("unavailable");
			expect(result.stopped).toBeNull();
			expect(result.passed.map(({ blockedRequest }) => blockedRequest)).toEqual([null, null]);
			expect(page.log.filter((entry) => entry.startsWith("begin"))).toEqual(["begin 0", "begin 1"]);
			expect(page.calls).not.toContain("release");
			expect(page.calls.at(-1)).toBe("finish");
		}
	});

	it("operates nothing when blocking is required and unavailable", async () => {
		const page = blockingPage([button(), button()], "declined");
		const result = await page.run({ requireRequestBlocking: true });

		expect(page.log).toEqual([]);
		expect(result).toMatchObject({
			failed: [],
			needsReview: [],
			passed: [],
			stopped: "requests-unblockable",
			requestBlocking: "unavailable",
			summary: { checked: 0, unchecked: 2 },
		});
		expect(page.calls.at(-1)).toBe("finish");
	});

	it("passes a trigger that works but left others collapsed, naming them and saying it was not restored", async () => {
		// Opening the second step locks the first shut, and closes a panel the audit skipped.
		const locked = new Set<FakeTrigger>();
		const steps = [button({ open: true }), button(), button({ open: true, skipped: true })];

		steps[0]!.onClick = (self) => {
			if (!locked.has(self)) {
				self.open = !self.open;
			}
		};
		steps[1]!.onClick = (self) => {
			if (!self.open) {
				steps[0]!.open = false;
				steps[2]!.open = false;
				locked.add(steps[0]!);
			}

			self.open = !self.open;
		};

		const result = await blockingPage(steps, "held", 2).run();

		expect(result.failed).toEqual([]);
		expect(result.needsReview).toEqual([]);
		expect(result.passed[0]).toMatchObject({ selector: "#trigger-0", restored: true });
		expect(result.passed[0]).not.toHaveProperty("leftCollapsed");
		// The selector it lists the first step under, and the one the page gave the skipped panel.
		expect(result.passed[1]).toMatchObject({
			selector: "#trigger-1",
			signals: [],
			restored: false,
			leftCollapsed: ["#trigger-0", "#page-2"],
		});
	});

	it("throws any other error from blockRequests before touching the page", async () => {
		const page = blockingPage([button()], "broken");

		await expect(page.run()).rejects.toThrow("interception failed");
		expect(page.calls).toEqual(["block"]);
		expect(page.log).toEqual([]);
	});
});
