// The start screen of a session that will work at one of Hatchway's places: the question, what is about to start, and the message
// box. Nothing is made before Send: the session is made then, gets the message, and opens. Pi's own start screen can't be
// opened with a machine already chosen, so this one stands beside it, of the same parts and in the same place.

import { Heading } from "@earendil-works/elanor-react";
import { type Context, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { PiMark, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { FirstLogin, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type SendHow,
	TranscriptColumn,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./new-session.module.css";

/** What a send gives the session it makes, as the person's own choices and the place's defaults have it. */
export type NewSessionChoices = { readonly model: ModelChoice; readonly private: boolean };

export function NewSessionScreen({
	place,
	draft,
	sentence,
	make,
}: {
	/** Where the session is made. */
	readonly place: WorkspaceId;
	/** What is about to start, as a key: what was written for it is kept under it. */
	readonly draft: string;
	readonly sentence: string;
	/** Makes the session; its workspace. A refusal gives the message back with why. */
	readonly make: (choices: NewSessionChoices, ctx: Context) => Promise<WorkspaceId>;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const offered = useSessionModels(place, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const nearest = useNearestDefaults(place);
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const [picked, setPicked] = useState<ModelChoice>();
	const model = picked ?? defaults?.model ?? firstOffered(models);
	const [asksLogin, setAsksLogin] = useState(false);
	const composer = useRef<ComposerHandle>(null);
	const known = offered.kind !== "loading" && nearest.kind !== "loading";
	// What a send that waits for the place's answers reads: the last render's.
	const now = useRef({ known, model, private: false, make });
	useLayoutEffect(() => {
		now.current = { known, model, private: defaults?.shared === false, make };
	});
	const open = useRef(true);
	useEffect(() => {
		open.current = true;
		return () => {
			open.current = false;
		};
	}, []);
	const send = async (_parts: readonly SendPart[], _how: SendHow, ctx: Context, handOver?: HandOver) => {
		while (!now.current.known) {
			ctx.abortSignal?.throwIfAborted();
			// Left before anything was made: the message goes back to this draft.
			if (!open.current) throw new Error(t("draftClosed"));
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		const { model: chosen, private: hidden, make: makes } = now.current;
		if (chosen === null) {
			setAsksLogin(true);
			throw new Error(t("draftNoModel"));
		}
		const made = await makes({ model: chosen, private: hidden }, ctx);
		handOver?.(sessionOf(made));
		if (open.current) links.open({ kind: "workspace", workspace: made });
	};
	const footer = useMemo(
		() => <ModelPicker addProvidersAt={place} models={models} onChange={setPicked} value={model} variant="ghost" />,
		[place, models, model],
	);
	const where = useMemo(() => ({ workspace: place }), [place]);
	return (
		// Marked as Pi's start screen is: a look that dresses that one dresses this one.
		<div className={styles.screen} data-coding-start="" data-hatchway-new-session="">
			<div className={styles.place}>
				<AttachDrop to={composer}>
					<TranscriptColumn>
						<div className={styles.block} data-coding-start-composer={place}>
							<div className={styles.head}>
								<PiMark size={52} />
								<Heading level={2}>{t("draftQuestion")}</Heading>
								<span className={styles.sentence} data-hatchway-new-sentence="">
									{sentence}
								</span>
							</div>
							{!asksLogin ? null : (
								<div className={styles.login}>
									<FirstLogin workspace={place} />
								</div>
							)}
							<Composer draft={draft} footer={footer} location={null} ref={composer} send={send} where={where} />
						</div>
					</TranscriptColumn>
				</AttachDrop>
			</div>
		</div>
	);
}
