import { describe, expect, it } from "bun:test";
import { renderRaceGif, renderStill } from "./gif";
import { simulateRace } from "./race";
import { seeded } from "./test-utils";

const ascii = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

describe("renderRaceGif", () => {
	it("encodes a full 16-dog race well under Discord's upload limit", async () => {
		const names = Array.from({ length: 16 }, (_, i) => `Người chơi ${i + 1}`);
		const race = simulateRace(names, seeded(9));
		const gif = await renderRaceGif(race, { teamSize: 3 });

		expect(ascii(gif.buffer.subarray(0, 6))).toBe("GIF89a");
		expect(gif.buffer.at(-1)).toBe(0x3b); // GIF trailer
		expect(gif.buffer.length).toBeLessThan(5 * 1024 * 1024);
		// Plays the whole race, intro included, before the final frame.
		expect(gif.playMs).toBeGreaterThan(race.duration * 1000);
		expect(gif.frames).toBeGreaterThan(race.duration * 10);
	}, 30_000);

	it("plays once instead of looping, so it rests on the standings", async () => {
		const race = simulateRace(["Rex", "Max"], seeded(2));
		const gif = await renderRaceGif(race);
		expect(ascii(gif.buffer)).not.toContain("NETSCAPE2.0");
	}, 30_000);
});

describe("renderStill", () => {
	it("draws names with emoji and Vietnamese diacritics without throwing", () => {
		const race = simulateRace(
			["🐕 Đạt", "Bình", "Nguyễn Hoàng Huy"],
			seeded(4),
		);
		const png = renderStill(race, race.duration, { teamSize: 1 });
		expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
	});
});
