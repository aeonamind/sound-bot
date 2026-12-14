import { describe, expect, it } from "bun:test";
import {
	normalize,
	parseDuration,
	parseSearchResponse,
	pickBestMatch,
	type YtMusicSong,
} from "./youtube-music";

const song = (overrides: Partial<YtMusicSong>): YtMusicSong => ({
	videoId: "id",
	title: "Blinding Lights",
	artists: "The Weeknd",
	album: "After Hours",
	durationSec: 200,
	thumbnail: null,
	...overrides,
});

function listItem(videoId: string, title: string, meta: string) {
	return {
		musicResponsiveListItemRenderer: {
			playlistItemData: { videoId },
			flexColumns: [
				{
					musicResponsiveListItemFlexColumnRenderer: {
						text: { runs: [{ text: title }] },
					},
				},
				{
					musicResponsiveListItemFlexColumnRenderer: {
						text: { runs: meta.split(/( • )/).map((text) => ({ text })) },
					},
				},
			],
			thumbnail: {
				musicThumbnailRenderer: {
					thumbnail: { thumbnails: [{ url: "small" }, { url: "large" }] },
				},
			},
		},
	};
}

describe("parseSearchResponse", () => {
	it("extracts songs from the shelf", () => {
		const json = {
			contents: {
				tabbedSearchResultsRenderer: {
					tabs: [
						{
							tabRenderer: {
								content: {
									sectionListRenderer: {
										contents: [
											{ itemSectionRenderer: {} },
											{
												musicShelfRenderer: {
													contents: [
														listItem(
															"RKvRLLQtDbg",
															"Lạc Trôi",
															"Sơn Tùng M-TP • Lạc Trôi • 3:53",
														),
														{ musicResponsiveListItemRenderer: {} },
													],
												},
											},
										],
									},
								},
							},
						},
					],
				},
			},
		};

		expect(parseSearchResponse(json)).toEqual([
			{
				videoId: "RKvRLLQtDbg",
				title: "Lạc Trôi",
				artists: "Sơn Tùng M-TP",
				album: "Lạc Trôi",
				durationSec: 233,
				thumbnail: "large",
			},
		]);
	});

	it("returns [] for unexpected payloads", () => {
		expect(parseSearchResponse(null)).toEqual([]);
		expect(parseSearchResponse({ contents: {} })).toEqual([]);
	});
});

describe("parseDuration", () => {
	it("parses m:ss and h:mm:ss", () => {
		expect(parseDuration("3:53")).toBe(233);
		expect(parseDuration("1:02:03")).toBe(3723);
		expect(parseDuration("293M plays")).toBeNull();
	});
});

describe("normalize", () => {
	it("strips Vietnamese diacritics and punctuation", () => {
		expect(normalize("Lạc Trôi (Đỉnh)")).toBe("lac troi dinh");
	});
});

describe("pickBestMatch", () => {
	const target = {
		title: "Blinding Lights",
		author: "The Weeknd",
		durationMs: 200_040,
	};

	it("prefers the original over variants and covers", () => {
		const songs = [
			song({ videoId: "cover", artists: "Bossa Nova Covers" }),
			song({ videoId: "remix", title: "Blinding Lights (Remix)" }),
			song({ videoId: "orig" }),
		];
		expect(pickBestMatch(songs, target)?.videoId).toBe("orig");
	});

	it("keeps a variant when the requested title asks for it", () => {
		const songs = [
			song({ videoId: "orig" }),
			song({ videoId: "remix", title: "Blinding Lights (Remix)" }),
		];
		expect(
			pickBestMatch(songs, { ...target, title: "Blinding Lights - Remix" })
				?.videoId,
		).toBe("remix");
	});

	it("uses duration to break ties", () => {
		const songs = [
			song({ videoId: "long", durationSec: 260 }),
			song({ videoId: "exact", durationSec: 201 }),
		];
		expect(pickBestMatch(songs, target)?.videoId).toBe("exact");
	});

	it("matches any of several artists", () => {
		const songs = [song({ videoId: "x", artists: "Ben&Ben & Angela Ken" })];
		expect(
			pickBestMatch(songs, {
				title: "Blinding Lights",
				author: "Angela Ken, Someone",
			})?.videoId,
		).toBe("x");
	});

	it("returns null when nothing matches confidently", () => {
		const songs = [song({ title: "Roots", artists: "Ben&Ben" })];
		expect(pickBestMatch(songs, target)).toBeNull();
		expect(pickBestMatch([], target)).toBeNull();
	});
});
