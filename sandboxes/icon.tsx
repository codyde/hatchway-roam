// The places' marks: Hatchway's cube for a sandbox, its laptop for this Mac (This Pi) and its servers for another
// computer, drawn on Hatchway's 16-pixel grid from the brand kit's iconography and like Pi's icons: the same props,
// 20 px unless `size` says otherwise, and decorative unless named.

import { forwardRef, type ReactNode, type SVGProps } from "react";

/** What Pi's icons take (`IconProps` of `@earendil-works/elanor-icons-react`). */
export type SandboxIconProps = SVGProps<SVGSVGElement> & {
	/** Width and height, unless `width` or `height` is given. Defaults to 20. */
	readonly size?: number | string;
};

/** One of the brand kit's marks (see the file's head). */
const Mark = forwardRef<SVGSVGElement, SandboxIconProps & { readonly d: string }>(function Mark(
	{ size = 20, children, d, ...props },
	ref,
) {
	const named = props["aria-label"] != null || props["aria-labelledby"] != null;
	return (
		<svg
			{...props}
			ref={ref}
			xmlns="http://www.w3.org/2000/svg"
			width={props.width ?? size}
			height={props.height ?? size}
			viewBox="0 0 16 16"
			fill="none"
			role={props.role ?? (named ? "img" : undefined)}
			aria-hidden={props["aria-hidden"] ?? (named ? undefined : true)}
			focusable={props.focusable ?? "false"}
		>
			<path d={d} fill="none" stroke="currentColor" strokeLinejoin="bevel" strokeWidth={2} />
			{children as ReactNode}
		</svg>
	);
});

/** Hatchway's cube: a sandbox, Hatchway's or Railway's. */
export const SandboxIcon = forwardRef<SVGSVGElement, SandboxIconProps>(function SandboxIcon(props, ref) {
	return <Mark {...props} d="M2 5L8 2L14 5V11L8 14L2 11ZM2 5L8 8L14 5M8 8V14" ref={ref} />;
});

/** Hatchway's laptop: this Mac, where Pi runs. */
export const ThisPiIcon = forwardRef<SVGSVGElement, SandboxIconProps>(function ThisPiIcon(props, ref) {
	return <Mark {...props} d="M3 12V3H13V12M0 13H16" ref={ref} />;
});

/** Hatchway's servers: another computer a session can work on. */
export const MachineIcon = forwardRef<SVGSVGElement, SandboxIconProps>(function MachineIcon(props, ref) {
	return <Mark {...props} d="M2 2H14V14H2ZM2 8H14M4 5H6M4 11H6M9 5H12M9 11H12" ref={ref} />;
});
