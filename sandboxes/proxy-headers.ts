// What the private preview proxy changes in the headers it carries, beside dropping the hop-by-hop ones (`proxy.ts`).
//
// Cookies: a browser keeps them per host, not per port, so every preview and Pi itself on 127.0.0.1 share one jar. An
// app's cookies are therefore kept under names of its preview's own (`<jar>` before the name): the app gets back what it
// set, and neither Pi's cookies nor another preview's ever reach it, nor its own ever count as Pi's.
//
// Framing: a private preview is the person's own app beside their conversation, so its refusal to be framed
// (`X-Frame-Options`, `frame-ancestors`) is taken off here. The public link keeps it.

//
// Addresses: the app knows itself as 127.0.0.1 at its own port. A page's `Origin` and `Referer` name the proxy's address and
// become the app's, or its check against cross-site requests would refuse its own forms; another site's stay as they
// are, so that check still works. A redirect to the app's own address becomes the proxy's.

import { createHash } from "node:crypto";

/** The name prefix of preview `key`'s cookies: fixed for one sandbox's port, whatever port the proxy has today. */
export function cookieJar(key: string): string {
	return `hwp-${createHash("sha256").update(key).digest("hex").slice(0, 12)}-`;
}

/** The app's own cookies of a browser's `Cookie` header, their names as the app set them; none: no header. */
export function cookiesIn(header: string, jar: string): string | undefined {
	const own = header
		.split(";")
		.map((pair) => pair.trim())
		.filter((pair) => pair.startsWith(jar))
		.map((pair) => pair.slice(jar.length));
	return own.length === 0 ? undefined : own.join("; ");
}

/**
 * An app's `Set-Cookie` as the browser keeps it. The preview is plain HTTP on 127.0.0.1: `Domain` can't match, and
 * `Secure` (with the `SameSite=None` that needs it) would have some browsers drop the cookie.
 */
export function cookieOut(header: string, jar: string): string | undefined {
	const [pair = "", ...attributes] = header.split(";").map((part) => part.trim());
	if (pair.indexOf("=") <= 0) return undefined;
	const kept = attributes.filter(
		(attribute) => !/^(domain(=|$)|secure$|partitioned$|samesite=none$)/i.test(attribute),
	);
	return [`${jar}${pair}`, ...kept].join("; ");
}

/** A `Content-Security-Policy` without its `frame-ancestors`; `undefined` when nothing else is in it. */
export function framable(policy: string): string | undefined {
	const kept = policy
		.split(",")
		.map((one) =>
			one
				.split(";")
				.map((directive) => directive.trim())
				.filter((directive) => directive !== "" && !/^frame-ancestors(\s|$)/i.test(directive))
				.join("; "),
		)
		.filter((one) => one !== "");
	return kept.length === 0 ? undefined : kept.join(", ");
}

/** A preview's addresses: the proxy's, which the browser knows, and the app's own port in the sandbox. */
export type Ends = { readonly jar: string; readonly proxyPort: number; readonly appPort: number };

/** Request header `name: value` as the app gets it; `undefined`: left out. */
export function requestHeader(name: string, value: string, { jar, proxyPort, appPort }: Ends): string | undefined {
	if (name === "cookie") return cookiesIn(value, jar);
	if (name !== "origin" && name !== "referer") return value;
	const own = `http://127.0.0.1:${proxyPort}`;
	return value === own || value.startsWith(`${own}/`)
		? `http://127.0.0.1:${appPort}${value.slice(own.length)}`
		: value;
}

/** Response header `name: value` as the browser gets it; `undefined`: left out. */
export function responseHeader(name: string, value: string, { jar, proxyPort, appPort }: Ends): string | undefined {
	switch (name) {
		case "set-cookie":
			return cookieOut(value, jar);
		case "x-frame-options":
			return undefined;
		case "content-security-policy":
			return framable(value);
		case "location":
			return value.replace(
				/^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0):(\d+)(?=\/|\?|#|$)/i,
				(all, _host, port) => (Number(port) === appPort ? `http://127.0.0.1:${proxyPort}` : all),
			);
		default:
			return value;
	}
}
