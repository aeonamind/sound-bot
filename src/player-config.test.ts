import { describe, expect, it } from "bun:test";
import type { Track } from "discord-player";
import {
	applyEncoderBitrate,
	defaultNodeOptions,
	isOpusPassthrough,
	isWebmHeader,
	markOpusPassthrough,
	resolveEncoderBitrate,
} from "./player-config";

describe("encoder bitrate", () => {
	it("never goes below 128 kbps and caps at 256 kbps", () => {
		expect(resolveEncoderBitrate(undefined)).toBe(128_000);
		expect(resolveEncoderBitrate(64_000)).toBe(128_000);
		expect(resolveEncoderBitrate(192_000)).toBe(192_000);
		expect(resolveEncoderBitrate(384_000)).toBe(256_000);
	});

	it("prefers the native encoder's setBitrate", () => {
		const calls: string[] = [];
		const encoder = {
			setBitrate: () => {
				throw new Error("wrapper is broken with mediaplex");
			},
			encoder: { setBitrate: (b: number) => calls.push(`native:${b}`) },
		};
		expect(applyEncoderBitrate(encoder, 128_000)).toBe(true);
		expect(calls).toEqual(["native:128000"]);
		expect(applyEncoderBitrate(null, 128_000)).toBe(false);
	});
});

describe("opus passthrough", () => {
	it("detects the WebM EBML header", () => {
		expect(isWebmHeader(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe(
			true,
		);
		expect(isWebmHeader(Buffer.from("....ftypM4A "))).toBe(false);
		expect(isWebmHeader(Buffer.from([0x1a, 0x45]))).toBe(false);
	});

	it("tracks which tracks are passed through", () => {
		const track = {} as Track;
		expect(isOpusPassthrough(track)).toBe(false);
		markOpusPassthrough(track, true);
		expect(isOpusPassthrough(track)).toBe(true);
		markOpusPassthrough(track, false);
		expect(isOpusPassthrough(track)).toBe(false);
		expect(isOpusPassthrough(null)).toBe(false);
	});

	it("disables every DSP stage discord-player checks before skipping PCM", () => {
		expect(defaultNodeOptions).toMatchObject({
			disableVolume: true,
			disableEqualizer: true,
			disableBiquad: true,
			disableFilterer: true,
			disableResampler: true,
			disableCompressor: true,
			disableReverb: true,
			disableSeeker: true,
		});
	});
});
