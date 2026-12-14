/**
 * YouTube Music "Songs" search, used to bridge Spotify tracks to the official
 * studio audio (Art Tracks / "- Topic" uploads) instead of whatever video ranks
 * first on regular YouTube — usually an MV with intros, SFX or a different mix.
 *
 * Uses the unofficial InnerTube endpoint the YouTube Music web app calls; any
 * failure returns [] so the caller can fall back to plain YouTube search.
 */

const SEARCH_URL =
	"https://music.youtube.com/youtubei/v1/search?prettyPrint=false";
const CLIENT_VERSION = "1.20250101.01.00";
/** Search filter: Songs only. */
const SONGS_FILTER = "EgWKAQIIAWoMEA4QChADEAQQCRAF";
const TIMEOUT_MS = 5_000;

export interface YtMusicSong {
	videoId: string;
	title: string;
	artists: string;
	album: string | null;
	durationSec: number | null;
	thumbnail: string | null;
}

export interface MatchTarget {
	title: string;
	author: string;
	durationMs?: number;
}

type Run = { text?: string };
type FlexColumn = {
	musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: Run[] } };
};
type ListItem = {
	musicResponsiveListItemRenderer?: {
		flexColumns?: FlexColumn[];
		playlistItemData?: { videoId?: string };
		thumbnail?: {
			musicThumbnailRenderer?: {
				thumbnail?: { thumbnails?: { url?: string }[] };
			};
		};
	};
};

export async function searchYoutubeMusicSongs(
	query: string,
): Promise<YtMusicSong[]> {
	try {
		const res = await fetch(SEARCH_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: "https://music.youtube.com",
			},
			body: JSON.stringify({
				context: {
					client: {
						clientName: "WEB_REMIX",
						clientVersion: CLIENT_VERSION,
						hl: "en",
					},
				},
				query,
				params: SONGS_FILTER,
			}),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!res.ok) return [];
		return parseSearchResponse(await res.json());
	} catch {
		return [];
	}
}

export function parseSearchResponse(json: unknown): YtMusicSong[] {
	// biome-ignore lint/suspicious/noExplicitAny: untyped InnerTube payload
	const tabs = (json as any)?.contents?.tabbedSearchResultsRenderer?.tabs;
	const sections: unknown[] =
		tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ?? [];

	const songs: YtMusicSong[] = [];
	for (const section of sections) {
		// biome-ignore lint/suspicious/noExplicitAny: untyped InnerTube payload
		const items: ListItem[] = (section as any)?.musicShelfRenderer?.contents;
		if (!Array.isArray(items)) continue;

		for (const item of items) {
			const song = parseListItem(item);
			if (song) songs.push(song);
		}
	}
	return songs;
}

function parseListItem(item: ListItem): YtMusicSong | null {
	const r = item.musicResponsiveListItemRenderer;
	const videoId = r?.playlistItemData?.videoId;
	if (!r || !videoId) return null;

	const columnText = (i: number) =>
		(
			r.flexColumns?.[i]?.musicResponsiveListItemFlexColumnRenderer?.text
				?.runs ?? []
		)
			.map((run) => run.text ?? "")
			.join("");

	const title = columnText(0).trim();
	// "Artist & Other • Album • 3:53"
	const meta = columnText(1)
		.split(" • ")
		.map((s) => s.trim());
	const last = meta.at(-1) ?? "";
	const durationSec = parseDuration(last);
	const fields = durationSec === null ? meta : meta.slice(0, -1);

	const thumbs =
		r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];

	return {
		videoId,
		title,
		artists: fields[0] ?? "",
		album: fields[1] ?? null,
		durationSec,
		thumbnail: thumbs.at(-1)?.url ?? null,
	};
}

export function parseDuration(text: string): number | null {
	if (!/^\d+(:\d{1,2}){1,2}$/.test(text)) return null;
	return text.split(":").reduce((acc, part) => acc * 60 + Number(part), 0);
}

/** Variants that should only match when the requested title asks for them. */
const VARIANT_MARKERS = [
	"remix",
	"live",
	"karaoke",
	"instrumental",
	"cover",
	"acoustic",
	"sped up",
	"slowed",
	"nightcore",
	"8d",
	"lofi",
	"lo-fi",
	"piano",
	"violin",
	"version",
	"edit",
	"mix",
] as const;

export function normalize(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.replace(/đ/gi, "d")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function splitArtists(author: string): string[] {
	return author
		.split(/,|&|\bfeat\.?|\bft\.?|\sx\s/i)
		.map(normalize)
		.filter(Boolean);
}

function hasWord(haystack: string, word: string): boolean {
	return ` ${haystack} `.includes(` ${word} `);
}

export function scoreSong(song: YtMusicSong, target: MatchTarget): number {
	const songTitle = normalize(song.title);
	const wantTitle = normalize(target.title);
	let score = 0;

	if (songTitle === wantTitle) score += 3;
	else if (songTitle.includes(wantTitle) || wantTitle.includes(songTitle))
		score += 1;
	else score -= 3;

	for (const marker of VARIANT_MARKERS) {
		const m = normalize(marker);
		if (hasWord(songTitle, m) && !hasWord(wantTitle, m)) score -= 4;
	}

	const songArtists = normalize(song.artists);
	const wantArtists = splitArtists(target.author);
	if (wantArtists.some((a) => songArtists.includes(a))) score += 2;
	else score -= 2;

	if (target.durationMs && song.durationSec !== null) {
		const diff = Math.abs(song.durationSec - target.durationMs / 1000);
		if (diff <= 3) score += 3;
		else if (diff <= 10) score += 1;
		else if (diff > 20) score -= 3;
	}

	return score;
}

const MIN_MATCH_SCORE = 4;

/** Best confident match (ties keep YouTube Music's ranking), or null. */
export function pickBestMatch(
	songs: YtMusicSong[],
	target: MatchTarget,
): YtMusicSong | null {
	let best: YtMusicSong | null = null;
	let bestScore = Number.NEGATIVE_INFINITY;

	for (const song of songs) {
		const score = scoreSong(song, target);
		if (score > bestScore) {
			best = song;
			bestScore = score;
		}
	}

	return bestScore >= MIN_MATCH_SCORE ? best : null;
}
