import { describe, expect, it } from "bun:test";
import { ComponentType } from "discord.js";
import { buildRaceView, MAX_VIEW_TEXT, viewTextLength } from "./components";
import { simulateRace } from "./race";
import { seeded } from "./test-utils";

function texts(view: ReturnType<typeof buildRaceView>): string[] {
	return view
		.toJSON()
		.components.filter((c) => c.type === ComponentType.TextDisplay)
		.map((c) => ("content" in c ? String(c.content) : ""));
}

const NAMES = ["An", "Bình", "Cường", "Dũng", "Đạt", "Khoa", "Huy"];

describe("buildRaceView", () => {
	const race = simulateRace(NAMES, seeded(21));

	it("shows the title, commentary and coloured track while racing", () => {
		const view = buildRaceView(race, 4, 3, { colors: true, teamSize: 3 });
		const [head, live, track] = texts(view);

		expect(head).toStartWith("## 🏁 Dog Race");
		expect(head).toContain("7 dogs · teams of 3");
		expect(live.length).toBeGreaterThan(0);
		expect(track).toStartWith("```ansi\n");
		expect(texts(view).join("\n")).not.toContain("Results");
	});

	it("adds results and teams once the race is over", () => {
		const view = buildRaceView(race, race.duration, 0, {
			colors: true,
			teamSize: 3,
		});
		const all = texts(view).join("\n");

		expect(all).toContain("Finished!");
		expect(all).toContain("### 🏆 Results");
		expect(all).toContain("### 👥 Teams");
		expect(all).toContain("🔴 **Team 1**");
		expect(all).toContain("🟢 **Team 3**");
		const separators = view
			.toJSON()
			.components.filter((c) => c.type === ComponentType.Separator);
		expect(separators).toHaveLength(2);
	});

	it("leaves teams out when everyone would be on one team", () => {
		const small = simulateRace(["Rex", "Max", "Luna"], seeded(2));
		const view = buildRaceView(small, small.duration, 0, {
			colors: false,
			teamSize: 3,
		});
		expect(texts(view).join("\n")).not.toContain("Teams");
	});

	it("stays under Discord's text limit with a full field of long names", () => {
		const names = Array.from(
			{ length: 16 },
			(_, i) => `${"*_~".repeat(9)}${String(i).padStart(4, "0")}`,
		);
		const race = simulateRace(names, seeded(8));
		const view = buildRaceView(race, race.duration, 0, {
			colors: true,
			teamSize: 2,
		});
		expect(viewTextLength(view)).toBeLessThanOrEqual(MAX_VIEW_TEXT);
	});
});
