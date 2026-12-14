import type { Readable } from "node:stream";
import type {
	GuildNodeCreateOptions,
	PostProcessedResult,
	Track,
} from "discord-player";

/**
 * FFmpeg input tuning for streams that can't be passed through (MP4/AAC from
 * yt-dlp, play-dl, SoundCloud). Only set for those tracks: discord-player
 * treats any FFmpeg args as "needs FFmpeg" and would skip Opus passthrough.
 */
export const ffmpegInputArgs = [
	"-probesize",
	"32768",
	"-analyzeduration",
	"500000",
	"-fflags",
	"+genpts",
	"-thread_queue_size",
	"512",
] as const;

export const defaultNodeOptions: GuildNodeCreateOptions = {
	leaveOnEmpty: true,
	leaveOnEmptyCooldown: 60_000,
	leaveOnEnd: true,
	leaveOnEndCooldown: 60_000,
	selfDeaf: true,
	bufferingTimeout: 10_000,
	connectionTimeout: 30_000,
	// No PCM-stage DSP, so WebM/Opus from YouTube reaches Discord untouched
	// (no decode + re-encode). Trade-off: no /music volume, filters or seek;
	// listeners adjust volume per user in Discord.
	disableVolume: true,
	disableEqualizer: true,
	disableBiquad: true,
	disableFilterer: true,
	disableResampler: true,
	disableCompressor: true,
	disableReverb: true,
	disableSeeker: true,
	// discord-player's default hook reports every stream as Raw (PCM), which
	// overrides the "opus" type it chose for demuxed WebM/Opus: the packets are
	// then re-encoded as if they were PCM and playback ends after ~100 ms.
	onAfterCreateStream: async (stream, _queue, track) => ({
		stream,
		type: resolveStreamType(stream, track),
	}),
};

/**
 * Passthrough tracks reach the dispatcher as an object-mode stream of Opus
 * packets (WebM demuxer output); everything else is s16le PCM from FFmpeg.
 */
export function resolveStreamType(
	stream: Readable,
	track: Track | null | undefined,
): PostProcessedResult["type"] {
	const opus = isOpusPassthrough(track) && stream.readableObjectMode;
	return (opus ? "opus" : "raw") as PostProcessedResult["type"];
}

const opusPassthroughTracks = new WeakSet<Track>();

/** Records whether the extractor handed this track's audio over as WebM/Opus. */
export function markOpusPassthrough(track: Track, passthrough: boolean): void {
	if (passthrough) opusPassthroughTracks.add(track);
	else opusPassthroughTracks.delete(track);
}

export function isOpusPassthrough(track: Track | null | undefined): boolean {
	return !!track && opusPassthroughTracks.has(track);
}

/** WebM/Matroska files start with the EBML magic number 1A 45 DF A3. */
export function isWebmHeader(chunk: Uint8Array): boolean {
	return (
		chunk.length >= 4 &&
		chunk[0] === 0x1a &&
		chunk[1] === 0x45 &&
		chunk[2] === 0xdf &&
		chunk[3] === 0xa3
	);
}

/**
 * Opus bitrate for the bot's re-encode, used only when a track can't be
 * passed through (non-WebM sources). Left unset, libopus picks ~99 kbps,
 * which audibly degrades YouTube's ~130 kbps Opus source. Never go below
 * 128 kbps; follow the voice channel when it allows more (boosted servers).
 */
export const MIN_ENCODER_BITRATE = 128_000;
export const MAX_ENCODER_BITRATE = 256_000;

export function resolveEncoderBitrate(channelBitrate?: number | null): number {
	return Math.min(
		MAX_ENCODER_BITRATE,
		Math.max(MIN_ENCODER_BITRATE, channelBitrate ?? 0),
	);
}

type MaybeBitrate = { setBitrate?: unknown } | null | undefined;

/**
 * Applies the bitrate to discord-voip's Opus encoder. Calls the native
 * encoder directly: @discord-player/opus's own setBitrate() looks for
 * `applyEncoderCTL`, which mediaplex doesn't have (it throws), and also
 * clamps to 128 kbps.
 */
export function applyEncoderBitrate(
	encoder: unknown,
	bitrate: number,
): boolean {
	const wrapper = encoder as (MaybeBitrate & { encoder?: MaybeBitrate }) | null;
	for (const target of [wrapper?.encoder, wrapper]) {
		if (typeof target?.setBitrate === "function") {
			target.setBitrate(bitrate);
			return true;
		}
	}
	return false;
}
