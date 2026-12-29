// The sandbox's mark: Hatchway's cube on its 16-pixel grid (the brand kit's iconography), drawn like Pi's icons: the
// same props, 20 px unless `size` says otherwise, and decorative unless named.

import { forwardRef, type ReactNode, type SVGProps } from "react";

/** What Pi's icons take (`IconProps` of `@earendil-works/elanor-icons-react`). */
export type SandboxIconProps = SVGProps<SVGSVGElement> & {
	/** Width and height, unless `width` or `height` is given. Defaults to 20. */
	readonly size?: number | string;
};

/** Hatchway's cube: a sandbox. */
export const SandboxIcon = forwardRef<SVGSVGElement, SandboxIconProps>(function SandboxIcon(
	{ size = 20, children, ...props },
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
			<path
				d="M2 5L8 2L14 5V11L8 14L2 11ZM2 5L8 8L14 5M8 8V14"
				fill="none"
				stroke="currentColor"
				strokeLinejoin="bevel"
				strokeWidth={2}
			/>
			{children as ReactNode}
		</svg>
	);
});
