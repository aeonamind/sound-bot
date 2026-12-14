declare module "gifenc" {
	export type Palette = number[][];
	export type PaletteFormat = "rgb565" | "rgb444" | "rgba4444";

	export interface WriteFrameOptions {
		palette?: Palette;
		/** Frame delay in milliseconds (stored in 1/100 s). */
		delay?: number;
		/** -1 plays once, 0 loops forever, n loops n extra times. */
		repeat?: number;
		transparent?: boolean;
		transparentIndex?: number;
		/** GIF disposal method; 1 keeps the frame for the next one to draw over. */
		dispose?: number;
		first?: boolean;
	}

	export interface GIFEncoderInstance {
		writeFrame(
			index: Uint8Array,
			width: number,
			height: number,
			options?: WriteFrameOptions,
		): void;
		finish(): void;
		bytes(): Uint8Array;
		bytesView(): Uint8Array;
		reset(): void;
	}

	export function GIFEncoder(options?: {
		auto?: boolean;
		initialCapacity?: number;
	}): GIFEncoderInstance;

	export function quantize(
		rgba: Uint8Array | Uint8ClampedArray,
		maxColors: number,
		options?: { format?: PaletteFormat; oneBitAlpha?: boolean | number },
	): Palette;

	export function applyPalette(
		rgba: Uint8Array | Uint8ClampedArray,
		palette: Palette,
		format?: PaletteFormat,
	): Uint8Array;
}
