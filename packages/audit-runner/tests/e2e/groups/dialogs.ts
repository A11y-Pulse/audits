import type { PageGroup } from "../expectations";

const NATIVE = "native.html";

const CUSTOM = "custom.html";

const LOAD_MODAL = "load-modal.html";

export const dialogs: PageGroup = {
	name: "dialogs",
	variants: [NATIVE, CUSTOM, LOAD_MODAL],
	expectations: [
		{
			scenario: "tab loop reaches the last focusable element",
			audit: "focus-appearance",
			target: "#delete-account",
			outcome: "passes",
			variants: [NATIVE],
		},
		{
			scenario: "modal open at load keeps Tab inside it but closes on Escape",
			audit: "keyboard-trap",
			target: "#newsletter",
			outcome: "passes",
			variants: [LOAD_MODAL],
		},
		{
			scenario: "skip link is not the first stop while the load-time modal holds focus",
			audit: "skip-link-activation",
			outcome: "inapplicable",
			variants: [LOAD_MODAL],
		},
		{
			scenario: "load-time modal's own fields are reached by the tab loop",
			audit: "focus-appearance",
			target: "#newsletter-close",
			outcome: "passes",
			variants: [LOAD_MODAL],
		},
		{
			scenario: "focus held inside a modal is not disorder",
			audit: "focus-order",
			outcome: "clean",
			variants: [LOAD_MODAL],
		},
		{
			scenario: "dialog triggers do not change context on focus",
			audit: "context-change-on-focus",
			target: "#open-good",
			outcome: "passes",
			variants: [NATIVE],
		},
		{
			scenario: "modal triggers do not change context on focus",
			audit: "context-change-on-focus",
			target: "#open-trap",
			outcome: "passes",
			variants: [CUSTOM],
		},
		{
			scenario: "text area that swallows Tab is the last stop and still measured",
			audit: "focus-appearance",
			target: "#code-editor",
			outcome: "passes",
			variants: [CUSTOM],
		},
		{
			scenario: "no keyboard trap anywhere on the page",
			audit: "keyboard-trap",
			outcome: "passes",
			variants: [NATIVE],
		},
		{
			scenario: "text area that swallows Tab with no other keyboard exit",
			audit: "keyboard-trap",
			target: "#code-editor",
			outcome: "incomplete",
			variants: [CUSTOM],
		},
		{
			scenario: "native modal dialog",
			audit: "dialog-focus-management",
			target: "#open-good",
			outcome: "passes",
			variants: [NATIVE],
		},
		{
			scenario: "native modal whose cancel handler blocks Escape",
			audit: "dialog-focus-management",
			target: "#open-broken",
			outcome: "incomplete",
			variants: [NATIVE],
		},
		{
			scenario: "non-modal date picker that does not trap focus",
			audit: "dialog-focus-management",
			target: "#open-datepicker",
			outcome: "clean",
			variants: [NATIVE],
		},
		{
			scenario: "custom modal following the APG pattern",
			audit: "dialog-focus-management",
			target: "#open-apg",
			outcome: "passes",
			variants: [CUSTOM],
		},
		{
			scenario: "custom modal that leaves focus on its trigger and outside on the next Tab",
			audit: "dialog-focus-management",
			target: "#open-no-focus-in",
			outcome: "violations",
			variants: [CUSTOM],
		},
		{
			scenario: "custom modal that contains Tab with no verified keyboard exit",
			audit: "dialog-focus-management",
			target: "#open-trap",
			outcome: "incomplete",
			variants: [CUSTOM],
		},
		{
			scenario: "custom modal that drops focus to the body on close",
			audit: "dialog-focus-management",
			target: "#open-no-return",
			outcome: "violations",
			variants: [CUSTOM],
		},
		{
			scenario: "custom modal that lets Tab escape to the page",
			audit: "dialog-focus-management",
			target: "#open-leaky",
			outcome: "incomplete",
			variants: [CUSTOM],
		},
		{
			scenario: "low-contrast answer inside a closed details element",
			audit: "color-contrast",
			target: "#faq-low-contrast",
			outcome: "violations",
			variants: [NATIVE],
			todo: "states opened by activation are not explored",
		},
		{
			scenario: "image with no alt inside an unselected tab panel",
			audit: "image-alt",
			target: "#trip-photo",
			outcome: "violations",
			variants: [NATIVE],
			todo: "states opened by activation are not explored",
		},
		{
			scenario: "button revealing its aria-controls region with no expanded state",
			audit: "disclosure-state-not-exposed",
			target: "#faq-toggle",
			outcome: "violations",
			variants: [NATIVE],
			todo: "states opened by activation are not explored",
		},
		{
			scenario:
				"button with aria-controls and no aria-expanded is not operated: nothing declares it a disclosure",
			audit: "disclosure-operability",
			target: "#faq-toggle",
			outcome: "clean",
			variants: [NATIVE],
		},
		{
			scenario: "native details element is left to the browser",
			audit: "disclosure-operability",
			target: "summary",
			outcome: "clean",
			variants: [NATIVE],
		},
		{
			scenario: "page with no declared disclosures",
			audit: "disclosure-operability",
			outcome: "inapplicable",
			variants: [CUSTOM],
		},
		{
			scenario: "dialog page with nothing that moves on its own",
			audit: "moving-content",
			outcome: "inapplicable",
		},
	],
};
