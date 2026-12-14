import { PassThrough, type Readable } from "node:stream";
import {
	BaseExtractor,
	type ExtractorInfo,
	type ExtractorSearchContext,
	type ExtractorStreamable,
	type GuildQueueHistory,
	QueryType,
	type SearchQueryType,
	Track,
	Util,
} from "discord-player";
import play from "play-dl";
import { isWebmHeader, markOpusPassthrough } from "../../player-config";
import { pickBestMatch, searchYoutubeMusicSongs } from "../../youtube-music";
import {
	getYtDlpStreamFlags,
	loadYoutubeCookieHeader,
	logYtDlpConfig,
	resolveYoutubeDl,
} from "../../yt-dlp";

const youtubedl = resolveYoutubeDl();

/** discord-voip StreamType.WebmOpus */
const WEBM_OPUS = "webm/opus";

type YtDlpStream = { stream: Readable; webm: boolean };

type BridgeData = {
	title: string;
	description: string;
	author: string;
	url: string;
	thumbnail: string;
	durationRaw: string;
	views: number;
	live: boolean;
};

type BridgeSource = {
	identifier: string;
	createBridgeQuery?: (track: Track) => string;
};

export class PlayDLExtractor extends BaseExtractor {
	static identifier = "com.soundbot.playdl-extractor" as const;

	async activate(): Promise<void> {
		this.protocols = ["ytsearch", "youtube"];
		logYtDlpConfig();

		const cookieHeader = loadYoutubeCookieHeader();
		if (cookieHeader) {
			await play.setToken({ youtube: { cookie: cookieHeader } });
			console.log("[playdl-extractor] YouTube cookies loaded for play-dl");
		}
	}

	async validate(
		query: string,
		type?: SearchQueryType | null,
	): Promise<boolean> {
		if (typeof query !== "string" || !query.trim()) return false;

		const ytResult = play.yt_validate(query);
		if (ytResult === "video" || ytResult === "playlist") return true;

		return (
			type === QueryType.YOUTUBE ||
			type === QueryType.YOUTUBE_SEARCH ||
			type === QueryType.AUTO ||
			type === QueryType.AUTO_SEARCH
		);
	}

	async handle(
		query: string,
		context: ExtractorSearchContext,
	): Promise<ExtractorInfo> {
		const ytResult = play.yt_validate(query);

		if (ytResult === "video") {
			return this.handleVideoURL(query, context);
		}

		return this.handleSearch(query, context);
	}

	private async handleVideoURL(
		url: string,
		context: ExtractorSearchContext,
	): Promise<ExtractorInfo> {
		try {
			const { video_details: v } = await play.video_basic_info(url);
			const track = this.buildTrack(
				{
					title: v.title ?? "Unknown",
					description: v.description ?? "",
					author: v.channel?.name ?? "Unknown",
					url: v.url,
					thumbnail: v.thumbnails[0]?.url ?? "",
					durationRaw: Util.buildTimeCode(
						Util.parseMS(v.durationInSec * 1_000),
					),
					views: v.views ?? 0,
					live: v.live,
				},
				context,
				QueryType.YOUTUBE,
			);
			return this.createResponse(null, [track]);
		} catch {
			return this.createResponse();
		}
	}

	private async handleSearch(
		query: string,
		context: ExtractorSearchContext,
	): Promise<ExtractorInfo> {
		try {
			const results = await play.search(query, {
				source: { youtube: "video" },
				limit: 5,
			});

			const tracks = results.map((v) =>
				this.buildTrack(
					{
						title: v.title ?? "Unknown",
						description: v.description ?? "",
						author: v.channel?.name ?? "Unknown",
						url: v.url,
						thumbnail: v.thumbnails[0]?.url ?? "",
						durationRaw: v.durationRaw ?? "0:00",
						views: v.views ?? 0,
						live: v.live,
					},
					context,
					QueryType.YOUTUBE_SEARCH,
				),
			);

			return this.createResponse(null, tracks);
		} catch {
			return this.createResponse();
		}
	}

	private buildTrack(
		data: BridgeData,
		context: ExtractorSearchContext,
		queryType: SearchQueryType,
	): Track {
		const track = new Track(this.context.player, {
			title: data.title,
			description: data.description,
			author: data.author,
			url: data.url,
			thumbnail: data.thumbnail,
			duration: data.durationRaw,
			views: data.views,
			live: data.live,
			source: "youtube",
			requestedBy: context.requestedBy,
			queryType,
		});
		track.extractor = this;
		return track;
	}

	/**
	 * Resolves once yt-dlp has produced its first audio bytes. If it exits
	 * before that (403, bot check, …) the promise rejects, so the caller can
	 * fall back instead of handing the player an empty stream that ends in
	 * silence without ever raising a playerError.
	 */
	private createYtDlpStream(youtubeUrl: string): Promise<YtDlpStream> {
		const subprocess = youtubedl.exec(youtubeUrl, getYtDlpStreamFlags());
		const output = new PassThrough({ highWaterMark: 1024 * 1024 * 4 });
		let cleaned = false;
		let lastError = "";

		const firstData = new Promise<YtDlpStream>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error("yt-dlp produced no audio within 30s"));
				cleanup();
			}, 30_000);
			subprocess.stdout?.once("data", (chunk: Buffer) => {
				clearTimeout(timer);
				resolve({ stream: output, webm: isWebmHeader(chunk) });
			});
			subprocess.once("close", (code) => {
				clearTimeout(timer);
				reject(
					new Error(
						`yt-dlp exited with code ${code} before any audio: ${lastError || "no error output"}`,
					),
				);
			});
		});
		// Rejections after the first chunk are irrelevant; avoid unhandled ones.
		firstData.catch(() => {});

		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			subprocess.stdout?.unpipe(output);
			if (!subprocess.killed) subprocess.kill("SIGKILL");
		};

		const isBenignPipeError = (err: unknown): boolean => {
			const code = (err as NodeJS.ErrnoException)?.code;
			const message =
				err instanceof Error ? err.message.toLowerCase() : String(err);
			return (
				code === "EPIPE" ||
				message.includes("broken pipe") ||
				message.includes("premature close")
			);
		};

		subprocess.stdout?.pipe(output);

		subprocess.stderr?.on("data", (chunk: Buffer | string) => {
			const message = chunk.toString();
			if (message.includes("ERROR")) lastError = message.trim();
			if (message.includes("ERROR") || message.includes("warning")) {
				console.warn(`[yt-dlp] ${message.trim()}`);
			}
		});

		subprocess.on("error", (err) => {
			if (!isBenignPipeError(err)) {
				console.warn(`[yt-dlp] subprocess error: ${err.message}`);
			}
			cleanup();
		});

		subprocess.stdout?.on("error", (err) => {
			if (!isBenignPipeError(err)) {
				console.warn(`[yt-dlp] stdout error: ${err.message}`);
			}
			cleanup();
		});

		subprocess.on("close", (code) => {
			if (code !== 0 && code !== null && !cleaned) {
				console.warn(
					`[yt-dlp] process exited with code ${code} for ${youtubeUrl}`,
				);
			}
			cleanup();
			if (!output.destroyed) output.end();
		});

		output.on("error", (err) => {
			if (!isBenignPipeError(err)) {
				console.warn(`[yt-dlp] stream error: ${err.message}`);
			}
			cleanup();
		});

		output.on("close", cleanup);

		return firstData;
	}

	private async createPlayDlStream(youtubeUrl: string): Promise<Readable> {
		const info = await play.video_info(youtubeUrl);
		const result = await play.stream_from_info(info, {
			discordPlayerCompatibility: true,
		});
		return result.stream;
	}

	/**
	 * WebM/Opus from yt-dlp is handed to discord-player as-is so its Opus
	 * packets go to Discord without a decode/re-encode round trip; anything
	 * else (MP4/AAC, play-dl) goes through FFmpeg.
	 */
	private async resolveYoutubeStream(
		track: Track,
		youtubeUrl: string,
	): Promise<ExtractorStreamable> {
		let ytDlpMessage = "";
		try {
			const { stream, webm } = await this.createYtDlpStream(youtubeUrl);
			markOpusPassthrough(track, webm);
			return webm ? { $fmt: WEBM_OPUS, stream } : stream;
		} catch (error) {
			ytDlpMessage = error instanceof Error ? error.message : String(error);
			console.warn(
				`[playdl-extractor] yt-dlp stream failed, trying play-dl: ${youtubeUrl} (${ytDlpMessage})`,
			);
		}

		try {
			const stream = await this.createPlayDlStream(youtubeUrl);
			markOpusPassthrough(track, false);
			return stream;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(
				`YouTube stream unavailable for: ${youtubeUrl} (yt-dlp: ${ytDlpMessage}; play-dl: ${message})`,
			);
		}
	}

	async stream(track: Track): Promise<ExtractorStreamable> {
		const url = track.bridgedTrack?.url ?? track.url;
		if (!url || play.yt_validate(url) !== "video") {
			throw new Error(`Cannot stream non-YouTube URL: ${url ?? "undefined"}`);
		}

		return this.resolveYoutubeStream(track, url);
	}

	async bridge(
		track: Track,
		sourceExtractor: BridgeSource | null,
	): Promise<ExtractorStreamable | null> {
		if (sourceExtractor?.identifier === PlayDLExtractor.identifier) {
			return this.stream(track);
		}

		const query =
			sourceExtractor?.createBridgeQuery?.(track) ??
			`${track.author} - ${track.title}`;

		try {
			const data =
				(await this.findOfficialAudio(track, query)) ??
				(await this.findYoutubeVideo(query));
			if (!data) return null;

			track.bridgedTrack = this.buildTrack(
				data,
				{ requestedBy: track.requestedBy },
				QueryType.YOUTUBE_SEARCH,
			);
			track.bridgedExtractor = this;

			return await this.resolveYoutubeStream(track, data.url);
		} catch {
			return null;
		}
	}

	/** Official studio audio from YouTube Music, if a confident match exists. */
	private async findOfficialAudio(
		track: Track,
		query: string,
	): Promise<BridgeData | null> {
		const songs = await searchYoutubeMusicSongs(query);
		const song = pickBestMatch(songs, {
			title: track.title,
			author: track.author,
			durationMs: track.durationMS || undefined,
		});

		if (!song) {
			console.log(
				`[playdl-extractor] no YouTube Music match for "${query}" (${songs.length} results), using YouTube search`,
			);
			return null;
		}

		console.log(
			`[playdl-extractor] "${query}" → YouTube Music: ${song.artists} - ${song.title} (${song.videoId})`,
		);

		return {
			title: song.title,
			description: "",
			author: song.artists,
			url: `https://www.youtube.com/watch?v=${song.videoId}`,
			thumbnail: song.thumbnail ?? track.thumbnail ?? "",
			durationRaw:
				song.durationSec !== null
					? Util.buildTimeCode(Util.parseMS(song.durationSec * 1_000))
					: track.duration,
			views: 0,
			live: false,
		};
	}

	private async findYoutubeVideo(query: string): Promise<BridgeData | null> {
		const results = await play.search(query, {
			source: { youtube: "video" },
			limit: 1,
		});

		const video = results[0];
		if (!video?.url || play.yt_validate(video.url) !== "video") return null;

		return {
			title: video.title ?? "Unknown",
			description: video.description ?? "",
			author: video.channel?.name ?? "Unknown",
			url: video.url,
			thumbnail: video.thumbnails[0]?.url ?? "",
			durationRaw: video.durationRaw ?? "0:00",
			views: video.views ?? 0,
			live: video.live,
		};
	}

	emptyResponse(): ExtractorInfo {
		return this.createResponse(null, []);
	}

	async getRelatedTracks(
		_track: Track,
		_history: GuildQueueHistory,
	): Promise<ExtractorInfo> {
		return this.createResponse();
	}
}
