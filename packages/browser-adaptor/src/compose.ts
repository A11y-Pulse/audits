import type { PageFunction } from "./adaptor.js";

/**
 * Give a page function the helpers it calls. Each helper is declared, by its own name, inside the
 * function the page receives, so a helper must be self-contained and keep its name when bundled.
 */
export function withHelpers<F extends PageFunction>(helpers: PageFunction[], fn: F): F {
	const declarations = helpers.map((helper) => `const ${helper.name} = ${helper.toString()};`);
	const source = `function (...args) {\n${declarations.join("\n")}\nreturn (${fn.toString()})(...args);\n}`;
	const page = (...args: never[]) => fn(...args);

	Object.defineProperties(page, {
		name: { value: fn.name },
		toString: { value: () => source },
	});

	return page as F;
}
