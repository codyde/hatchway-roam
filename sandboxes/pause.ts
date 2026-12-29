import type { Context } from "@earendil-works/pi-roam/v1";

/** Waits `ms`, or until `scope` aborts. */
export function pause(ms: number, scope: Context): Promise<void> {
	const signal = scope.abortSignal;
	if (signal?.aborted === true) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms);
		function done(): void {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		signal?.addEventListener("abort", done, { once: true });
	});
}
