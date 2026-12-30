// The Preview pane: a session's previews of its sandbox, beside the conversation. It shows which preview (when there
// are several), the address with Reload and Open in browser, a desktop or phone width, Make public link / Make
// private with Copy link, the open ask to make one public, and the page in a sandboxed frame. A page reached from
// another device can't open a 127.0.0.1 address: there it says so and offers the public link. Opened by itself the
// first time an agent opens a preview while someone watches the session, and never again after it was closed.

import { Button, IconButton, type IconButtonProps, Tooltip } from "@earendil-works/elanor-react";
import { idOf, type RequestId, type ThingId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type Forward, type ForwardId, ForwardsOn, PortsKind } from "@earendil-works/pi-roam/v1/ports";
import {
	CheckIcon,
	ComputerIcon,
	LinkIcon,
	LockIcon,
	OpenInNewIcon,
	PublicIcon,
	RefreshIcon,
	useAction,
	useHeldEach,
	useMessages,
	useRequest,
	useTargetNames,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SessionPartProps, type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { Sandbox } from "./contract.ts";
import { PreviewPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { PreviewAsks } from "./preview-asks.ts";
import "./preview-pane.css";

const NONE: readonly ThingId[] = [];
const FORWARD_READ = ["forwards"] as const;
const ASK_READ = ["asks"] as const;
const PORTS_READ = [] as const;
/** How long a frame may take to load before the app is said not to allow frames. */
const FRAME_WAIT_MS = 3000;

/** What the page stores about a session's pane: `"opened"` by itself, `"closed"` once it was closed. */
function flagKey(session: string): string {
	return `hatchway-sandbox-preview:${session}`;
}

function readFlag(key: string): string | undefined {
	try {
		return window.localStorage.getItem(key) ?? undefined;
	} catch {
		return undefined;
	}
}

function writeFlag(key: string, value: string): void {
	try {
		window.localStorage.setItem(key, value);
	} catch {
		// The page keeps nothing: the pane just opens again.
	}
}

/** Whether this page is on the Mac that runs this Pi (the only place a 127.0.0.1 address opens). */
function onThisMac(): boolean {
	const host = window.location.hostname;
	return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/** The session's sandbox and its previews' holds, shared by the pane and its opener. */
function usePreviews(session: SessionPartProps["session"], conversation: SessionPartProps["conversation"]) {
	const location = useConversationLocation(session, conversation);
	const machine = location.kind === "ready" ? (location.chosen?.machine ?? undefined) : undefined;
	const names = useTargetNames({
		things: machine === undefined ? NONE : [machine as ThingId],
		at: session,
	});
	const named = machine === undefined ? undefined : names.things.get(machine);
	const sandbox =
		named?.kind === Sandbox.name && machine !== undefined
			? { machine: machine as MachineId, name: named.name }
			: undefined;
	const listed = useThings(session, { kind: PortsKind });
	const portsThing =
		listed.kind === "ready"
			? listed.rows.map((row) => idOf(PortsKind, row)).find((id) => id !== undefined)
			: undefined;
	const params = useMemo(
		() =>
			sandbox === undefined || portsThing === undefined
				? []
				: [{ workspace: session, forwards: portsThing, machine: sandbox.machine }],
		[session, portsThing, sandbox],
	);
	const holds = useHeldEach(ForwardsOn, params, FORWARD_READ);
	const askHolds = useHeldEach(PreviewAsks, params, ASK_READ);
	const portsHold = useThing(PortsKind, session, portsThing, PORTS_READ);
	const forwardsHold = holds[0];
	const forwards =
		forwardsHold !== undefined && forwardsHold.kind === "ready" ? forwardsHold.held.data.forwards.rows : [];
	const asks = askHolds[0] !== undefined && askHolds[0].kind === "ready" ? askHolds[0].held.data.asks : [];
	const manage = portsHold.kind === "ready" ? portsHold.held.can.manage : undefined;
	return { sandbox, machine: sandbox?.machine, forwards, asks, manage, listed };
}

/** The header item: opens the pane by itself the first time a preview appears, once per session. */
export function PreviewOpener({ session, conversation }: SessionPartProps) {
	const side = useSessionSide();
	const { forwards } = usePreviews(session, conversation);
	const count = forwards.length;
	useEffect(() => {
		if (side === undefined || count === 0) return;
		const key = flagKey(session);
		if (readFlag(key) !== undefined) return;
		writeFlag(key, "opened");
		side.open(PreviewPane, undefined, { focus: false });
	}, [side, count, session]);
	return null;
}

/** The Preview pane itself. */
export function PreviewPaneView({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const { sandbox, machine, forwards, asks, manage, listed } = usePreviews(session, conversation);
	const action = useAction(manage);
	const [picked, setPicked] = useState<ForwardId | undefined>(undefined);
	const [width, setWidth] = useState<"desktop" | "phone">("desktop");
	const [reloads, setReloads] = useState(0);
	const [copied, setCopied] = useState<"none" | "done" | "failed">("none");
	const [refused, setRefused] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const onMac = onThisMac();

	// Once this pane was shown and gone again, it never opens by itself again for the session.
	useEffect(
		() => () => {
			const key = flagKey(session);
			if (readFlag(key) !== undefined) writeFlag(key, "closed");
		},
		[session],
	);

	const chosen = forwards.find((row) => row.forward === picked) ?? forwards[0];
	const url = chosen?.url ?? null;
	const isPublic = chosen?.public === true && chosen.publicUrl !== null;
	// The address people take away: the public one while there is one. The frame always shows the private one.
	const shown = isPublic ? chosen.publicUrl : url;

	useEffect(() => {
		// `reloads` remounts the frame: the load watch starts over.
		void reloads;
		setRefused(false);
		if (timer.current !== undefined) clearTimeout(timer.current);
		if (url === null || !onMac) return;
		timer.current = setTimeout(() => setRefused(true), FRAME_WAIT_MS);
		return () => {
			if (timer.current !== undefined) clearTimeout(timer.current);
		};
	}, [url, reloads, onMac]);

	// The asks are read live; a settled one clears itself from the list.
	useEffect(() => {
		if (chosen === undefined && picked !== undefined) setPicked(undefined);
	}, [chosen, picked]);

	const copy = async (text: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied("done");
		} catch {
			setCopied("failed");
		}
	};

	if (listed.kind === "failed") {
		return (
			<div data-hatchway-preview="" data-empty="">
				<div data-hatchway-preview-empty="">
					<h3>{t("previewNone")}</h3>
					<p>{listed.error}</p>
				</div>
			</div>
		);
	}
	if (sandbox === undefined || forwards.length === 0) {
		return (
			<div data-hatchway-preview="" data-empty="">
				<div data-hatchway-preview-empty="">
					<h3>{t("previewNone")}</h3>
					<p>{t("previewNoneLine")}</p>
				</div>
			</div>
		);
	}
	const ask = asks.find((each) => each.forward === chosen?.forward);
	const title = (row: Forward): string => (row.name === "" ? t("previewPort", row.port) : row.name);
	return (
		<div data-hatchway-preview="" data-machine={machine}>
			{forwards.length > 1 ? (
				<div data-hatchway-preview-tabs="">
					{forwards.map((row) => (
						<button
							key={row.forward}
							type="button"
							data-hatchway-preview-tab={row.forward}
							data-selected={row.forward === chosen?.forward ? "" : undefined}
							onClick={() => setPicked(row.forward)}
						>
							{title(row)}
						</button>
					))}
				</div>
			) : null}
			<div data-hatchway-preview-bar="">
				<Act
					data-hatchway-preview-reload=""
					icon={<RefreshIcon />}
					label={t("previewReload")}
					onClick={() => setReloads((n) => n + 1)}
				/>
				<span
					data-address={chosen?.forward}
					data-hatchway-preview-address=""
					data-public-address={isPublic ? chosen?.forward : undefined}
				>
					{shown}
				</span>
				<Act
					data-hatchway-preview-copy={chosen?.forward}
					icon={copied === "done" ? <CheckIcon /> : <LinkIcon />}
					label={copied === "done" ? t("previewCopied") : t("previewCopy")}
					onClick={() => shown !== null && void copy(shown)}
				/>
				{shown === null ? null : (
					<Act
						data-hatchway-preview-open=""
						icon={<OpenInNewIcon />}
						label={t("previewOpen")}
						nativeButton={false}
						// biome-ignore lint/a11y/useAnchorContent: the button draws its icon inside, and its label names it.
						render={<a href={shown} rel="noopener noreferrer" target="_blank" />}
					/>
				)}
				<Act
					aria-pressed={width === "phone"}
					data-hatchway-preview-width={width === "phone" ? "desktop" : "phone"}
					icon={width === "phone" ? <ComputerIcon /> : <PhoneIcon />}
					label={width === "phone" ? t("previewDesktop") : t("previewPhone")}
					onClick={() => setWidth(width === "phone" ? "desktop" : "phone")}
				/>
			</div>
			<div data-hatchway-preview-share="">
				<span data-hatchway-preview-note="">
					{isPublic ? <PublicIcon size={16} /> : <LockIcon size={16} />}
					{isPublic ? t("previewPublicNote") : t("previewPrivateNote")}
				</span>
				{manage === undefined || chosen === undefined ? null : (
					<Button
						data-hatchway-preview-private={isPublic ? "" : undefined}
						data-hatchway-preview-public={isPublic ? undefined : ""}
						density="compact"
						disabled={action.pending}
						hierarchy="tertiary"
						onClick={() =>
							void action.run((ctx) =>
								manage.setPublic({ machine: machine!, forward: chosen.forward, public: !isPublic }, ctx),
							)
						}
					>
						{isPublic ? t("previewMakePrivate") : t("previewMakePublic")}
					</Button>
				)}
			</div>
			{copied === "failed" ? (
				<span data-hatchway-preview-note="" data-copy-failed="">
					{t("previewCopyFailed", shown ?? "")}
				</span>
			) : null}
			{action.error === undefined ? null : (
				<span data-hatchway-preview-note="" data-error="">
					{action.error}
				</span>
			)}
			{ask === undefined ? null : (
				<div data-hatchway-preview-ask={chosen?.forward}>
					<span data-hatchway-preview-note="">{t("previewPending", chosen?.port ?? 0)}</span>
					<PendingAsk request={ask.request} />
				</div>
			)}
			{!onMac ? (
				<div data-hatchway-preview-other="">
					<h3>{t("previewOtherDevice")}</h3>
					<p>{t("previewOtherDeviceLine")}</p>
					{chosen?.public && chosen.publicUrl !== null ? (
						<div data-hatchway-preview-bar="">
							<span data-hatchway-preview-address="">{chosen.publicUrl}</span>
							<button type="button" onClick={() => chosen.publicUrl !== null && void copy(chosen.publicUrl)}>
								{t("previewCopy")}
							</button>
						</div>
					) : null}
				</div>
			) : url === null ? null : (
				<>
					{refused ? (
						<div data-hatchway-preview-refused="">
							<h3>{t("previewFrameRefused")}</h3>
							<p>{t("previewFrameRefusedLine")}</p>
							<a data-hatchway-preview-link="" href={url} target="_blank" rel="noopener noreferrer">
								{t("previewOpen")}
							</a>
						</div>
					) : null}
					<div data-hatchway-preview-frame-wrap="" data-width={width}>
						<iframe
							key={`${chosen?.forward}:${reloads}`}
							data-hatchway-preview-frame=""
							src={url}
							title={chosen === undefined ? t("previewTitle") : title(chosen)}
							sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
							referrerPolicy="no-referrer"
							onLoad={() => {
								setRefused(false);
								if (timer.current !== undefined) clearTimeout(timer.current);
							}}
						/>
					</div>
				</>
			)}
		</div>
	);
}

/** Pi shares no phone icon with plugins (its icon package is not one they may import). */
function PhoneIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="20"
			stroke="currentColor"
			strokeWidth="1.5"
			viewBox="0 0 20 20"
			width="20"
		>
			<rect height="15" rx="2" width="9" x="5.5" y="2.5" />
			<path d="M8.75 14.75h2.5" />
		</svg>
	);
}

/** One of the bar's buttons: an icon, its words in a tooltip. */
function Act({
	icon,
	label,
	...props
}: { readonly icon: ReactElement; readonly label: string } & Omit<IconButtonProps, "children">) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={<IconButton {...props} aria-label={label} density="compact" hierarchy="tertiary" />}>
				{icon}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** The open ask to make a preview public, with its Allow and Decline buttons. */
function PendingAsk({ request }: { readonly request: string }) {
	const asked = useRequest(request as RequestId);
	if (!asked.shown) return null;
	return <div data-hatchway-preview-request={request}>{asked.renderForm()}</div>;
}
