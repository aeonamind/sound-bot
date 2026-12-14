/**
 * The text race as a Components V2 message: a container with a title,
 * live commentary, the track, and (once finished) results and teams.
 */
import {
	ContainerBuilder,
	escapeMarkdown,
	SeparatorSpacingSize,
	TextDisplayBuilder,
} from "discord.js";
import type { Race } from "./race";
import {
	bold,
	raceTeams,
	renderCommentary,
	renderTrack,
	resultLines,
} from "./render";

/** Discord caps the text across a Components V2 message at 4000 characters. */
export const MAX_VIEW_TEXT = 4000;

const RACING_COLOR = 0x5865f2;
const FINISHED_COLOR = 0xf1c40f;

export interface RaceViewOptions {
	/** ANSI colours in the track (desktop renders them). */
	colors: boolean;
	teamSize: number;
}

function sections(
	race: Race,
	timeSec: number,
	frame: number,
	options: RaceViewOptions,
): string[][] {
	const finished = timeSec >= race.duration;
	const teams = raceTeams(race, options.teamSize);
	const clock = Math.min(timeSec, race.duration).toFixed(1);
	const subtitle = [
		`${race.names.length} dogs`,
		teams.length > 0 ? `teams of ${options.teamSize}` : null,
		`⏱️ ${clock}s`,
	]
		.filter(Boolean)
		.join(" · ");

	const { photoFinish, lines } = resultLines(race);
	const winner = lines[0];

	const head = [
		finished ? "## 🏁 Dog Race — Finished!" : "## 🏁 Dog Race",
		`-# ${subtitle}`,
	].join("\n");
	const live = finished
		? `${photoFinish ? "📸 Photo finish! " : ""}${winner}`
		: renderCommentary(race, timeSec);
	const track = renderTrack(race, timeSec, frame, options);

	const parts: string[][] = [[head, live, track]];
	if (!finished) return parts;

	parts.push([`### 🏆 Results\n${lines.join("\n")}`]);
	if (teams.length > 0) {
		const teamLines = teams.map(
			(team) =>
				`${team.marker} ${bold(team.name)} · ${team.members
					.map((name) => escapeMarkdown(name))
					.join(", ")}`,
		);
		parts.push([`### 👥 Teams\n${teamLines.join("\n")}`]);
	}
	return parts;
}

function textLength(parts: string[][]): number {
	return parts.flat().reduce((sum, text) => sum + text.length, 0);
}

/**
 * The race at the given playback time. Falls back to an uncoloured track if
 * the escapes would push the message over Discord's text limit.
 */
export function buildRaceView(
	race: Race,
	timeSec: number,
	frame: number,
	options: RaceViewOptions,
): ContainerBuilder {
	let parts = sections(race, timeSec, frame, options);
	if (options.colors && textLength(parts) > MAX_VIEW_TEXT) {
		parts = sections(race, timeSec, frame, { ...options, colors: false });
	}

	const finished = timeSec >= race.duration;
	const container = new ContainerBuilder().setAccentColor(
		finished ? FINISHED_COLOR : RACING_COLOR,
	);
	parts.forEach((texts, index) => {
		if (index > 0) {
			container.addSeparatorComponents((separator) =>
				separator.setSpacing(SeparatorSpacingSize.Large),
			);
		}
		container.addTextDisplayComponents(
			texts.map((text) => new TextDisplayBuilder().setContent(text)),
		);
	});
	return container;
}

/** Total characters of text in a built view, for limit checks. */
export function viewTextLength(view: ContainerBuilder): number {
	const json = view.toJSON();
	let total = 0;
	const visit = (components: unknown[]) => {
		for (const component of components as Record<string, unknown>[]) {
			if (typeof component.content === "string") {
				total += component.content.length;
			}
			if (Array.isArray(component.components)) visit(component.components);
		}
	};
	visit(json.components);
	return total;
}
