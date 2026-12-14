import type { Player, Track } from "discord-player";
import { PlayDLExtractor } from "./bot/extractors/play-dl";
import { markOpusPassthrough } from "./player-config";

export const SOUNDCLOUD_EXTRACTOR_ID =
	"com.discord-player.soundcloudextractor" as const;

const fallbackUsed = new WeakMap<Track, string[]>();

/** Expected when skip/stop tears down FFmpeg while yt-dlp is still piping. */
export function isStreamTeardownError(error: Error): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	const msg = error.message.toLowerCase();

	return (
		error.name === "AbortError" ||
		code === "ABORT_ERR" ||
		code === "EPIPE" ||
		msg.includes("the operation was aborted") ||
		msg.includes("broken pipe") ||
		msg.includes("write epipe") ||
		msg.includes("premature close") ||
		msg.includes("stream destroyed")
	);
}

export function isYoutubeStreamError(error: Error): boolean {
	if (isStreamTeardownError(error)) return false;
	const stderr = (error as { stderr?: string }).stderr ?? "";
	const msg = `${error.message}\n${stderr}`.toLowerCase();

	return (
		msg.includes("yt-dlp") ||
		msg.includes("youtube") ||
		msg.includes("childprocesserror") ||
		msg.includes("sign in to confirm") ||
		msg.includes("not a bot") ||
		msg.includes("cookies are no longer valid") ||
		msg.includes("could not extract stream")
	);
}

export function isYoutubeBackedTrack(track: Track): boolean {
	const youtubeId = PlayDLExtractor.identifier;
	return (
		track.bridgedExtractor?.identifier === youtubeId ||
		(track.extractor?.identifier === youtubeId && !track.bridgedExtractor)
	);
}

export function hasUsedFallback(track: Track, source: string): boolean {
	return (fallbackUsed.get(track) ?? []).includes(source);
}

function markFallbackUsed(track: Track, source: string): void {
	const used = fallbackUsed.get(track) ?? [];
	if (!used.includes(source)) used.push(source);
	fallbackUsed.set(track, used);
}

export async function trySoundCloudBridge(
	player: Player,
	track: Track,
): Promise<boolean> {
	if (hasUsedFallback(track, "soundcloud")) return false;

	const soundcloud = player.extractors.resolve(SOUNDCLOUD_EXTRACTOR_ID);
	if (!soundcloud) return false;

	markFallbackUsed(track, "soundcloud");
	// SoundCloud audio goes through FFmpeg, never Opus passthrough.
	markOpusPassthrough(track, false);
	track.bridgedTrack = null;
	track.bridgedExtractor = null;

	try {
		const stream = await player.extractors.requestBridgeFrom(
			track,
			track.extractor ?? undefined,
			soundcloud,
		);
		return stream != null;
	} catch {
		return false;
	}
}
