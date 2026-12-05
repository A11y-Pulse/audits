import type { RequestFilter } from "./adaptor.js";

export const SAFE_METHODS: readonly string[] = ["GET", "HEAD", "OPTIONS"];

/** Whether a request must be aborted while controls are operated: any method outside `SAFE_METHODS`, or a main-frame navigation. */
export const unsafeRequest: RequestFilter = (request) =>
	!SAFE_METHODS.includes(request.method) || request.navigation;
