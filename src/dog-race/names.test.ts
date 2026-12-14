import { describe, expect, it } from "bun:test";
import {
	MAX_DOGS,
	mergeNames,
	nameKey,
	parseNames,
	splitIntoTeams,
	suggestNames,
	validateNames,
	voiceMemberNames,
} from "./names";

const VOICE = ["An", "Bình", "Cường", "Dũng", "Đạt"];

const values = (input: string, voice = VOICE) =>
	suggestNames(input, voice).map((choice) => choice.value);

describe("parseNames", () => {
	it("splits on commas and tidies whitespace", () => {
		expect(parseNames(" An ,  Bình  Minh,, ,Cường ")).toEqual([
			"An",
			"Bình Minh",
			"Cường",
		]);
		expect(parseNames(null)).toEqual([]);
	});
});

describe("mergeNames", () => {
	it("keeps the first spelling and drops accent/case-insensitive repeats", () => {
		expect(mergeNames(["Bình", "An"], ["binh", "Khoa", "AN"])).toEqual([
			"Bình",
			"An",
			"Khoa",
		]);
	});

	it("treats đ like d", () => {
		expect(nameKey("Đạt")).toBe(nameKey("dat"));
	});
});

describe("voiceMemberNames", () => {
	it("tells apart people sharing a display name", () => {
		expect(
			voiceMemberNames([
				{ displayName: "Khoa", username: "khoa.ng" },
				{ displayName: "Khoa", username: "khoa99" },
				{ displayName: "An", username: "an" },
			]),
		).toEqual(["Khoa (khoa.ng)", "Khoa (khoa99)", "An"]);
	});
});

describe("validateNames", () => {
	it("needs at least two dogs", () => {
		expect(validateNames(["An"])).toContain("at least 2");
	});

	it("caps the field size", () => {
		const many = Array.from({ length: MAX_DOGS + 1 }, (_, i) => `Dog${i}`);
		expect(validateNames(many)).toContain(`Maximum ${MAX_DOGS}`);
		expect(validateNames(many.slice(0, MAX_DOGS))).toBeNull();
	});

	it("rejects overlong and duplicate names", () => {
		expect(validateNames(["An", "x".repeat(40)])).toContain("at most");
		expect(validateNames(["Bình", "binh"])).toContain("unique");
	});
});

describe("suggestNames", () => {
	it("offers the whole voice channel, then each member, on an empty field", () => {
		expect(values("")).toEqual([
			"An, Bình, Cường, Dũng, Đạt",
			"An",
			"Bình",
			"Cường",
			"Dũng",
			"Đạt",
		]);
	});

	it("completes the name being typed, accent-insensitively", () => {
		expect(values("dung")).toEqual(["dung", "Dũng"]);
		expect(values("An, cu")).toEqual(["An, cu", "An, Cường"]);
	});

	it("keeps what was typed first, so custom names survive Enter", () => {
		expect(values("An, Khoa")[0]).toBe("An, Khoa");
	});

	it("only offers people not picked yet", () => {
		expect(values("An, Bình, ")).toEqual([
			"An, Bình",
			"An, Bình, Cường, Dũng, Đạt",
			"An, Bình, Cường",
			"An, Bình, Dũng",
			"An, Bình, Đạt",
		]);
	});

	it("still lets people type when nobody is in voice", () => {
		expect(values("", [])).toEqual([]);
		expect(values("Rex, Max", [])).toEqual(["Rex, Max"]);
	});

	it("respects Discord's choice limits", () => {
		const crowd = Array.from({ length: 40 }, (_, i) => `Player number ${i}`);
		const choices = suggestNames("", crowd);
		expect(choices.length).toBeLessThanOrEqual(25);
		for (const choice of choices) {
			expect(choice.value.length).toBeLessThanOrEqual(100);
			expect(choice.name).toBe(choice.value);
		}
	});
});

describe("splitIntoTeams", () => {
	it("chunks the finishing order, the last team taking the remainder", () => {
		expect(splitIntoTeams([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([
			[1, 2, 3],
			[4, 5, 6],
			[7],
		]);
		expect(splitIntoTeams([1, 2, 3, 4, 5, 6], 3)).toHaveLength(2);
	});
});
