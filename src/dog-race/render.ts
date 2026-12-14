import { escapeMarkdown } from "discord.js";
import { splitIntoTeams } from "./names";
import {
	type DogState,
	latestEvent,
	RACE_DISTANCE,
	type Race,
	type RaceEvent,
	rankDogs,
	snapshotAt,
} from "./race";
import { TEAM_STYLES, teamFor } from "./teams";

/**
 * Track cells between the start and finish posts. Each lane line stays
 * short (~40 columns) so it doesn't wrap inside a code block on mobile.
 */
export const TRACK_CELLS = 18;
export const MAX_NAME_WIDTH = 10;

const DOG_ICON = "🐶";
const FINISH_ICON = "🏁";
const MEDALS = ["🥇", "🥈", "🥉"];
const PHOTO_FINISH_SEC = 0.05;
const FAST_VELOCITY = 11;

// Every trail glyph must be a single-width, non-emoji character: emoji have
// no fixed width in Discord's monospace font and would shift the lane.
const SPRINT_TRAILS = ["»»»", "»»"] as const;
const STUMBLE_TRAILS = ["~", "~~"] as const;
const FAST_TRAIL = "»";

// Emoji and their glue (ZWJ, variation selectors, skin tones, keycaps).
const EMOJI_PATTERN =
	/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|︎|️|⃣/gu;
const MARK_PATTERN = /\p{M}/u;

function isWide(codePoint: number): boolean {
	return (
		(codePoint >= 0x1100 && codePoint <= 0x115f) ||
		(codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
		(codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
		(codePoint >= 0xf900 && codePoint <= 0xfaff) ||
		(codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
		(codePoint >= 0xff00 && codePoint <= 0xff60) ||
		(codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
		(codePoint >= 0x20000 && codePoint <= 0x3fffd)
	);
}

function charWidth(char: string): number {
	if (MARK_PATTERN.test(char)) return 0;
	return isWide(char.codePointAt(0)) ? 2 : 1;
}

/** Monospace columns a (emoji-free) string occupies. */
export function displayWidth(text: string): number {
	let width = 0;
	for (const char of text) width += charWidth(char);
	return width;
}

/** Truncate with an ellipsis and pad, by display width rather than length. */
export function fitToWidth(text: string, width: number): string {
	if (displayWidth(text) <= width) {
		return text + " ".repeat(width - displayWidth(text));
	}

	let result = "";
	let used = 0;
	for (const char of text) {
		const w = charWidth(char);
		if (used + w > width - 1) break;
		result += char;
		used += w;
	}
	return `${result}…${" ".repeat(width - 1 - used)}`;
}

/**
 * Name as shown inside the code block: no emoji (unpredictable width), no
 * backticks (would close the block), no control characters.
 */
export function toLaneLabel(name: string, index: number): string {
	const label = name
		.normalize("NFC")
		.replace(EMOJI_PATTERN, "")
		.replace(/[`\p{Cc}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	return label.length > 0 ? label : `Dog ${index + 1}`;
}

/** Wraps text in a colour; the identity when colours are off. */
export type Painter = (text: string, code: string) => string;

const plain: Painter = (text) => text;

/**
 * ANSI SGR colours for Discord ```ansi blocks. Escapes take no columns, so
 * alignment is the same as in plain text.
 */
export const ansi: Painter = (text, code) =>
	text.length > 0 ? `\u001b[${code}m${text}\u001b[0m` : "";

const GREY = "30";
const LEADER = "1;33";
const SPRINT = "1;36";
const STUMBLE = "31";
const FINISHED_NO_TEAM = "1;37";

function getTrail(dog: DogState, frame: number): [string, string] {
	if (dog.effect === "sprint") {
		return [SPRINT_TRAILS[frame % SPRINT_TRAILS.length], SPRINT];
	}
	if (dog.effect === "stumble") {
		return [STUMBLE_TRAILS[frame % STUMBLE_TRAILS.length], STUMBLE];
	}
	if (dog.velocity >= FAST_VELOCITY) return [FAST_TRAIL, "36"];
	return ["", ""];
}

/**
 * One lane: `╠═══»»🐶·········╢🏁`. Always TRACK_CELLS + 2 single-width
 * characters plus exactly the two emoji, so every lane lines up. `color` is
 * the finisher's team colour, painted over its run.
 */
export function renderLane(
	dog: DogState,
	frame: number,
	paint: Painter = plain,
	color: string = FINISHED_NO_TEAM,
): string {
	const finished = dog.finishedAt !== null;
	const lastCell = TRACK_CELLS - 1;
	// Only finishers reach the final cell, so the leader never looks done early.
	const dogCell = finished
		? lastCell
		: Math.min(
				lastCell - 1,
				Math.floor((dog.position / RACE_DISTANCE) * lastCell),
			);

	const [rawTrail, trailColor] = finished ? ["", ""] : getTrail(dog, frame);
	const trailLength = Math.min(rawTrail.length, dogCell);
	const trail = rawTrail.slice(rawTrail.length - trailLength);

	const run = "═".repeat(dogCell - trailLength);
	const ahead = "·".repeat(lastCell - dogCell);

	return [
		paint("╠", GREY),
		finished ? paint(run, color) : run,
		paint(trail, trailColor),
		DOG_ICON,
		paint(ahead, GREY),
		finished ? paint("╣", color) : paint("╢", GREY),
		FINISH_ICON,
	].join("");
}

export function bold(name: string): string {
	return `**${escapeMarkdown(name)}**`;
}

function describeEvent(race: Race, event: RaceEvent): string {
	const name = bold(race.names[event.dog]);
	switch (event.kind) {
		case "sprint":
			return `💨 ${name} finds another gear!`;
		case "stumble":
			return `😵 ${name} stumbles!`;
		case "lead":
			return `🔄 ${name} takes the lead!`;
		case "finish":
			return event.place === 1
				? `🏆 ${name} wins the race!`
				: `🏁 ${name} crosses the line in place #${event.place}`;
	}
}

/** The live commentary line (markdown) at the given time. */
export function renderCommentary(race: Race, timeSec: number): string {
	if (timeSec < 1) return "🔫 And they're off!";

	const event = latestEvent(race, timeSec);
	if (event) return describeEvent(race, event);
	const leader = rankDogs(snapshotAt(race, timeSec).dogs)[0];
	return `🐾 ${bold(race.names[leader])} is out in front`;
}

export interface TrackOptions {
	/** Colour the track with ANSI escapes (```ansi block). */
	colors?: boolean;
	/** Paint finishers in their team's colour. */
	teamSize?: number;
}

/** The race track at the given playback time, as a code block. */
export function renderTrack(
	race: Race,
	timeSec: number,
	frame: number,
	options: TrackOptions = {},
): string {
	const paint = options.colors ? ansi : plain;
	const teamSize = options.teamSize ?? 0;
	const snapshot = snapshotAt(race, Math.min(timeSec, race.duration));
	const places: number[] = [];
	rankDogs(snapshot.dogs).forEach((dog, rank) => {
		places[dog] = rank + 1;
	});

	const labels = race.names.map(toLaneLabel);
	const nameWidth = Math.min(
		MAX_NAME_WIDTH,
		Math.max(4, ...labels.map(displayWidth)),
	);
	const placeWidth = String(race.names.length).length;

	const lanes = snapshot.dogs.map((dog, index) => {
		const place = places[index];
		const finished = dog.finishedAt !== null;
		const team = finished ? teamFor(place, teamSize, race.names.length) : null;
		const teamColor = team ? `1;${team.ansi}` : FINISHED_NO_TEAM;
		const nameColor = team ? teamColor : place === 1 ? LEADER : "";
		const badge = finished
			? ` ${MEDALS[place - 1] ?? paint(`#${place}`, teamColor)}`
			: "";

		return [
			// Pad on the right: a code block must not start with whitespace.
			paint(String(place).padEnd(placeWidth), place === 1 ? LEADER : GREY),
			paint(fitToWidth(labels[index], nameWidth), nameColor),
			`${renderLane(dog, frame, paint, teamColor)}${badge}`,
		].join(" ");
	});

	const language = options.colors ? "ansi" : "";
	return `\`\`\`${language}\n${lanes.join("\n")}\n\`\`\``;
}

export interface ResultLines {
	photoFinish: boolean;
	lines: string[];
}

export function resultLines(race: Race): ResultLines {
	const { dogs } = race.snapshots[race.snapshots.length - 1];
	const order = rankDogs(dogs);
	const winnerTime = dogs[order[0]].finishedAt;

	const lines = order.map((dog, rank) => {
		const label = MEDALS[rank] ?? `${rank + 1}.`;
		const time = dogs[dog].finishedAt;
		if (time === null) return `${label} ${bold(race.names[dog])} — DNF`;

		const gap = rank === 0 ? "" : ` (+${(time - winnerTime).toFixed(2)}s)`;
		return `${label} ${bold(race.names[dog])} — ${time.toFixed(2)}s${gap}`;
	});

	const [first, second] = order;
	const photoFinish =
		second !== undefined &&
		dogs[first].finishedAt !== null &&
		dogs[second].finishedAt !== null &&
		dogs[second].finishedAt - dogs[first].finishedAt < PHOTO_FINISH_SEC;

	return { photoFinish, lines };
}

export function renderResults(race: Race): string {
	const { photoFinish, lines } = resultLines(race);
	const title = photoFinish
		? "📸 **PHOTO FINISH!** 🏆 **RESULTS**"
		: "🏆 **RACE RESULTS**";
	return `${title}\n\n${lines.join("\n")}`;
}

export interface Team {
	marker: string;
	name: string;
	members: string[];
}

/**
 * Teams drawn from the finishing order (1st–3rd together, and so on).
 * Empty when everyone would end up on a single team.
 */
export function raceTeams(race: Race, teamSize: number): Team[] {
	const { dogs } = race.snapshots[race.snapshots.length - 1];
	const order = rankDogs(dogs);
	if (order.length <= teamSize) return [];

	return splitIntoTeams(order, teamSize).map((team, index) => ({
		marker: TEAM_STYLES[index % TEAM_STYLES.length].marker,
		name: `Team ${index + 1}`,
		members: team.map((dog) => race.names[dog]),
	}));
}

export interface TeamField {
	name: string;
	value: string;
	inline: true;
}

/** Teams as inline embed fields, so they sit side by side. */
export function renderTeams(race: Race, teamSize: number): TeamField[] {
	return raceTeams(race, teamSize).map((team) => ({
		name: `${team.marker} ${team.name}`,
		value: team.members.map((name) => escapeMarkdown(name)).join("\n"),
		inline: true,
	}));
}
