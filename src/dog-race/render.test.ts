import { describe, expect, it } from "bun:test";
import { type DogState, RACE_DISTANCE, simulateRace } from "./race";
import {
	displayWidth,
	fitToWidth,
	renderLane,
	renderResults,
	renderTeams,
	renderTrack,
	TRACK_CELLS,
	toLaneLabel,
} from "./render";
import { seeded } from "./test-utils";

const EMOJI = /\p{Extended_Pictographic}️?/gu;

const ESC = String.fromCharCode(27);
const ANSI_ESCAPE = new RegExp(`${ESC}\\[[\\d;]*m`, "g");

/** The lines inside a code block (after its language tag), untrimmed. */
function lanesOf(block: string): string[] {
	return block.split("```")[1].split("\n").slice(1, -1);
}

/**
 * Lane width as Discord lays it out: ANSI escapes take no room, emoji are
 * counted separately since their width varies.
 */
function measure(line: string): { text: number; emoji: number } {
	const visible = line.replace(ANSI_ESCAPE, "");
	const emoji = visible.match(EMOJI)?.length ?? 0;
	return { text: displayWidth(visible.replace(EMOJI, "")), emoji };
}

function dog(partial: Partial<DogState>): DogState {
	return {
		position: 0,
		velocity: 0,
		effect: null,
		finishedAt: null,
		...partial,
	};
}

describe("renderLane", () => {
	it("keeps the same width wherever the dog is and whatever its trail", () => {
		const widths = new Set<string>();
		for (let position = 0; position <= RACE_DISTANCE; position += 2.5) {
			for (const effect of [null, "sprint", "stumble"] as const) {
				for (const velocity of [0, 10, 14]) {
					for (const frame of [0, 1, 2]) {
						const finished = position === RACE_DISTANCE ? 9.8 : null;
						const lane = renderLane(
							dog({ position, effect, velocity, finishedAt: finished }),
							frame,
						);
						widths.add(JSON.stringify(measure(lane)));
					}
				}
			}
		}
		// Posts + track cells, with the dog standing on one of the cells.
		expect([...widths]).toEqual([
			JSON.stringify({ text: TRACK_CELLS + 1, emoji: 2 }),
		]);
	});

	it("only puts the dog on the final cell once it has finished", () => {
		const nearlyThere = renderLane(dog({ position: 99.9 }), 0);
		const done = renderLane(dog({ position: 100, finishedAt: 9.8 }), 0);
		expect(nearlyThere).toContain("🐶·╢");
		expect(done).toContain("🐶╣");
	});
});

describe("labels", () => {
	it("strips emoji, backticks and control characters", () => {
		expect(toLaneLabel("🐕 Rex`` 🔥", 0)).toBe("Rex");
		expect(toLaneLabel("👨‍👩‍👧", 2)).toBe("Dog 3");
		expect(toLaneLabel("Mi\u0000lo", 0)).toBe("Milo");
	});

	it("measures combining marks and wide characters", () => {
		expect(displayWidth("Bông")).toBe(4);
		expect(displayWidth("Bông")).toBe(4);
		expect(displayWidth("ポチ")).toBe(4);
	});

	it("fits names to an exact display width", () => {
		expect(fitToWidth("Rex", 6)).toBe("Rex   ");
		expect(fitToWidth("Bartholomew", 6)).toBe("Barth…");
		expect(displayWidth(fitToWidth("ポチポチポチ", 6))).toBe(6);
		expect(displayWidth(fitToWidth("ポチポチポチ", 7))).toBe(7);
	});
});

describe("renderTrack", () => {
	const names = [
		"Buddy",
		"Ông Vàng",
		"🐕 Rex",
		"A really long dog name",
		"ポチ",
		"Max",
		"Luna",
		"Milo",
		"Bella",
		"Coco",
	];
	const race = simulateRace(names, seeded(3));

	for (const colors of [false, true]) {
		it(`lines every lane up at every point of the race (colors: ${colors})`, () => {
			for (let t = 0; t <= race.duration + 0.5; t += 0.3) {
				const block = renderTrack(race, t, Math.round(t * 10), {
					colors,
					teamSize: 3,
				});
				const lanes = lanesOf(block);
				expect(lanes).toHaveLength(names.length);
				// Discord may trim leading whitespace in a code block.
				for (const lane of lanes) expect(lane).not.toMatch(/^\s/);

				// Strip the finishing badge, which trails the flag.
				const widths = new Set(
					lanes.map((lane) =>
						JSON.stringify(
							measure(
								lane.replace(ANSI_ESCAPE, "").replace(/ (🥇|🥈|🥉|#\d+)$/u, ""),
							),
						),
					),
				);
				expect(widths.size).toBe(1);
			}
		});
	}

	it("stays narrow enough not to wrap on phones", () => {
		const block = renderTrack(race, race.duration, 0, { colors: true });
		for (const lane of lanesOf(block)) {
			const { text, emoji } = measure(lane);
			expect(text + emoji * 2).toBeLessThanOrEqual(42);
		}
	});

	it("uses an ansi block only when colouring", () => {
		const coloured = renderTrack(race, 5, 0, { colors: true });
		const plain = renderTrack(race, 5, 0, { colors: false });
		expect(coloured.startsWith("```ansi\n")).toBe(true);
		expect(coloured).toContain(`${ESC}[`);
		expect(plain.startsWith("```\n")).toBe(true);
		expect(plain).not.toContain(ESC);
		// Same picture once the colours are gone.
		expect(lanesOf(coloured).map((l) => l.replace(ANSI_ESCAPE, ""))).toEqual(
			lanesOf(plain),
		);
	});

	it("paints finishers in their team colour", () => {
		const block = renderTrack(race, race.duration, 0, {
			colors: true,
			teamSize: 3,
		});
		const winnerLane = lanesOf(block).find((lane) => lane.includes("🥇"));
		expect(winnerLane).toContain("\u001b[1;31m═"); // team 1 is red
	});

	it("escapes markdown in names outside the code block", () => {
		const tricky = simulateRace(["**bold**", "_under_"], seeded(1));
		expect(renderResults(tricky)).toContain("\\*\\*bold\\*\\*");
	});
});

describe("renderTeams", () => {
	it("groups the finishing order into teams", () => {
		const names = ["A", "B", "C", "D", "E", "F", "G"];
		const race = simulateRace(names, seeded(5));
		const teams = renderTeams(race, 3);
		const order = renderResults(race)
			.split("\n")
			.slice(2)
			.map((line) => line.match(/\*\*(\w)\*\*/u)[1]);

		expect(teams.map((team) => team.name)).toEqual([
			"🔴 Team 1",
			"🔵 Team 2",
			"🟢 Team 3",
		]);
		expect(teams.map((team) => team.value.split("\n"))).toEqual([
			order.slice(0, 3),
			order.slice(3, 6),
			order.slice(6),
		]);
	});

	it("skips teams when everyone fits on one", () => {
		const race = simulateRace(["A", "B", "C"], seeded(5));
		expect(renderTeams(race, 3)).toEqual([]);
	});
});

describe("renderResults", () => {
	it("lists every dog with the winner's time and gaps", () => {
		const race = simulateRace(["Buddy", "Max", "Rex"], seeded(11));
		const results = renderResults(race);
		const lines = results.split("\n").slice(2);

		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatch(/^🥇 \*\*\w+\*\* — \d+\.\d{2}s$/u);
		expect(lines[1]).toMatch(/^🥈 .* \(\+\d+\.\d{2}s\)$/u);
	});
});
