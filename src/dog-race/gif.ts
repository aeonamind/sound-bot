/**
 * Renders a simulated race as an animated GIF.
 *
 * Frames are drawn with @napi-rs/canvas, mapped to one shared palette and
 * encoded with gifenc. Every frame after the first only stores the pixels
 * that changed (the rest are transparent and show the previous frame), and
 * the static scenery is drawn once, so a race stays at a few MB at most.
 */
import { join } from "node:path";
import {
	type Canvas,
	createCanvas,
	GlobalFonts,
	type SKRSContext2D,
} from "@napi-rs/canvas";
import { applyPalette, GIFEncoder, type Palette, quantize } from "gifenc";
import { COATS, drawDog, NOSE_OFFSET, VESTS } from "./dog-sprite";
import {
	type DogState,
	interpolateAt,
	latestEvent,
	RACE_DISTANCE,
	type Race,
	type RaceEvent,
	rankDogs,
} from "./race";
import { toLaneLabel } from "./render";
import { type TeamStyle, teamFor } from "./teams";

const FONT_FAMILY = "Be Vietnam Pro";
const FONT_DIR = join(import.meta.dir, "../assets/fonts");

const WIDTH = 680;
const HEADER_HEIGHT = 54;
const STANDS_HEIGHT = 28;
const LANE_HEIGHT = 40;
const RAIL_HEIGHT = 8;
const TRACK_TOP = HEADER_HEIGHT + STANDS_HEIGHT;
const NAME_PANEL_WIDTH = 150;
const TEAM_STRIPE_WIDTH = 5;

const DOG_SCALE = 1;
/** Ground line, measured up from the bottom of a lane. */
const LANE_GROUND = 7;
const START_X = NAME_PANEL_WIDTH + 14;
/** Nose position at the start, with the whole dog behind the line. */
const START_NOSE_X = START_X + (NOSE_OFFSET + 30) * DOG_SCALE;
const FINISH_X = WIDTH - 112;
const PX_PER_METRE = (FINISH_X - START_NOSE_X) / RACE_DISTANCE;
// After the line, finishers pull up just short of their place badge.
const RUN_OUT_PX = 60;
const RUN_OUT_SEC = 2;
const RUN_OUT_METRES = 7;

const FRAME_MS = 60; // ~16.7 fps; GIF delays are stored in 1/100 s
const INTRO_MS = 1000;
const OUTRO_MS = 6000;
/** About 2.4 strides a second at racing speed: ~7 frames per stride. */
const STRIDE_METRES = 4.2;
const PALETTE_SAMPLES = 8;
const PALETTE_PIXEL_STRIDE = 7;

const COLORS = {
	header: "#17191c",
	title: "#ffffff",
	subtitle: "#b5bac1",
	accent: "#f1c40f",
	panel: ["#232428", "#2b2d31"],
	name: "#f2f3f5",
	stands: "#2b2f38",
	standsShadow: "#22252c",
	turf: ["#45914f", "#3e8648"],
	laneLine: "rgba(255, 255, 255, 0.28)",
	rail: "#f4f4f4",
	railShadow: "rgba(0, 0, 0, 0.25)",
	finishSign: "#d63a3a",
	ink: "#111111",
};

const CROWD = [
	"#e57373",
	"#64b5f6",
	"#ffd54f",
	"#81c784",
	"#ba68c8",
	"#ff8a65",
	"#f5f5f5",
	"#4db6ac",
	"#a1887f",
];
const SKIN = ["#f1c9a5", "#d9a679", "#a8744f", "#7a4f32"];

const MEDAL_COLORS = ["#f5c542", "#c0c6cc", "#cd7f32"];

let fontsLoaded = false;

function loadFonts(): void {
	if (fontsLoaded) return;
	for (const file of ["BeVietnamPro-SemiBold.ttf", "BeVietnamPro-Bold.ttf"]) {
		GlobalFonts.registerFromPath(join(FONT_DIR, file), FONT_FAMILY);
	}
	fontsLoaded = true;
}

function font(weight: number, size: number): string {
	return `${weight} ${size}px "${FONT_FAMILY}"`;
}

export interface GifOptions {
	/** Colour finishers by the team their place puts them in. */
	teamSize?: number;
}

export interface RaceGif {
	buffer: Buffer;
	/** How long the animation runs before settling on the final frame. */
	playMs: number;
	frames: number;
}

function canvasHeight(dogCount: number): number {
	return TRACK_TOP + dogCount * LANE_HEIGHT + RAIL_HEIGHT;
}

function laneTop(lane: number): number {
	return TRACK_TOP + lane * LANE_HEIGHT;
}

/** Fit text into maxWidth pixels, ending with an ellipsis if cut. */
function fitText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
	if (ctx.measureText(text).width <= maxWidth) return text;
	const chars = [...text];
	while (
		chars.length > 0 &&
		ctx.measureText(`${chars.join("")}…`).width > maxWidth
	) {
		chars.pop();
	}
	return `${chars.join("")}…`;
}

/** Small deterministic PRNG so the crowd looks the same in every race. */
function crowdRandom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 4294967296;
	};
}

function drawRail(ctx: SKRSContext2D, y: number): void {
	ctx.fillStyle = COLORS.railShadow;
	ctx.fillRect(NAME_PANEL_WIDTH, y + 3, WIDTH - NAME_PANEL_WIDTH, 2);
	ctx.fillStyle = COLORS.rail;
	ctx.fillRect(NAME_PANEL_WIDTH, y, WIDTH - NAME_PANEL_WIDTH, 3);
	for (let x = NAME_PANEL_WIDTH + 10; x < WIDTH; x += 30) {
		ctx.fillRect(x, y, 2, 6);
	}
}

function drawStands(ctx: SKRSContext2D): void {
	const top = HEADER_HEIGHT;
	ctx.fillStyle = COLORS.stands;
	ctx.fillRect(NAME_PANEL_WIDTH, top, WIDTH - NAME_PANEL_WIDTH, STANDS_HEIGHT);
	ctx.fillStyle = COLORS.standsShadow;
	ctx.fillRect(NAME_PANEL_WIDTH, top, WIDTH - NAME_PANEL_WIDTH, 9);

	// Two rows of spectators: shoulders then heads.
	const random = crowdRandom(7);
	for (const [rowY, offset] of [
		[top + 11, 0],
		[top + 19, 4],
	] as const) {
		for (let x = NAME_PANEL_WIDTH + 4 + offset; x < WIDTH - 2; x += 8) {
			const jitter = (random() - 0.5) * 2;
			ctx.fillStyle = CROWD[Math.floor(random() * CROWD.length)];
			ctx.beginPath();
			ctx.ellipse(x + jitter, rowY + 6, 3.6, 3, 0, Math.PI, 0);
			ctx.fill();
			ctx.fillStyle = SKIN[Math.floor(random() * SKIN.length)];
			ctx.beginPath();
			ctx.arc(x + jitter, rowY + 1, 2.3, 0, Math.PI * 2);
			ctx.fill();
		}
	}

	drawRail(ctx, top + STANDS_HEIGHT - 5);

	// Finish sign above the line.
	const signX = FINISH_X - 16;
	ctx.fillStyle = COLORS.finishSign;
	ctx.fillRect(signX, top + 3, 44, 13);
	ctx.fillStyle = "#ffffff";
	ctx.font = font(700, 9);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText("FINISH", signX + 22, top + 10);
	ctx.fillStyle = COLORS.rail;
	ctx.fillRect(FINISH_X + 5, top + 16, 2, STANDS_HEIGHT - 16);
}

function drawTurf(ctx: SKRSContext2D, dogCount: number): void {
	const top = TRACK_TOP;
	const bottom = top + dogCount * LANE_HEIGHT;

	// Mowing stripes across the track.
	for (let x = NAME_PANEL_WIDTH, i = 0; x < WIDTH; x += 34, i++) {
		ctx.fillStyle = COLORS.turf[i % 2];
		ctx.fillRect(x, top, Math.min(34, WIDTH - x), bottom - top);
	}

	ctx.fillStyle = COLORS.laneLine;
	for (let lane = 1; lane < dogCount; lane++) {
		ctx.fillRect(NAME_PANEL_WIDTH, laneTop(lane), WIDTH - NAME_PANEL_WIDTH, 1);
	}

	ctx.fillStyle = COLORS.rail;
	ctx.fillRect(START_X - 1, top, 3, bottom - top);

	// Chequered finish line, two squares wide.
	const square = 6;
	for (let y = top, row = 0; y < bottom; y += square, row++) {
		for (let col = 0; col < 2; col++) {
			ctx.fillStyle = (row + col) % 2 === 0 ? "#ffffff" : COLORS.ink;
			ctx.fillRect(
				FINISH_X + col * square,
				y,
				square,
				Math.min(square, bottom - y),
			);
		}
	}

	drawRail(ctx, bottom);
}

function drawPanel(ctx: SKRSContext2D, labels: string[]): void {
	ctx.fillStyle = COLORS.header;
	ctx.fillRect(0, HEADER_HEIGHT, NAME_PANEL_WIDTH, STANDS_HEIGHT);
	ctx.fillStyle = COLORS.subtitle;
	ctx.font = font(700, 10);
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillText("RUNNERS", 12, HEADER_HEIGHT + STANDS_HEIGHT / 2 + 1);

	labels.forEach((label, lane) => {
		const top = laneTop(lane);
		const middle = top + LANE_HEIGHT / 2;
		ctx.fillStyle = COLORS.panel[lane % 2];
		ctx.fillRect(0, top, NAME_PANEL_WIDTH, LANE_HEIGHT);

		// Lane badge in the colour of the dog's racing jacket.
		const vest = VESTS[lane % VESTS.length];
		ctx.fillStyle = vest.color;
		ctx.beginPath();
		ctx.roundRect(12, middle - 10, 20, 20, 4);
		ctx.fill();
		if (vest.stripes) {
			ctx.fillStyle = vest.stripes;
			ctx.fillRect(15, middle - 10, 2, 20);
			ctx.fillRect(27, middle - 10, 2, 20);
		}
		ctx.fillStyle = vest.text;
		ctx.font = font(700, 11);
		ctx.textAlign = "center";
		ctx.fillText(String(lane + 1), 22, middle + 1);

		ctx.fillStyle = COLORS.name;
		ctx.font = font(600, 14);
		ctx.textAlign = "left";
		ctx.fillText(fitText(ctx, label, NAME_PANEL_WIDTH - 46), 40, middle + 1);
	});

	ctx.fillStyle = COLORS.header;
	ctx.fillRect(0, laneTop(labels.length), NAME_PANEL_WIDTH, RAIL_HEIGHT);
}

/** Everything that never moves, drawn once per race. */
function drawScenery(labels: string[], height: number): Canvas {
	const canvas = createCanvas(WIDTH, height);
	const ctx = canvas.getContext("2d");
	drawStands(ctx);
	drawTurf(ctx, labels.length);
	drawPanel(ctx, labels);
	return canvas;
}

function describeEvent(race: Race, event: RaceEvent): string {
	const name = race.names[event.dog];
	switch (event.kind) {
		case "sprint":
			return `${name} finds another gear!`;
		case "stumble":
			return `${name} stumbles!`;
		case "lead":
			return `${name} takes the lead!`;
		case "finish":
			return event.place === 1
				? `${name} wins the race!`
				: `${name} crosses the line in place #${event.place}`;
	}
}

function commentary(race: Race, timeSec: number, dogs: DogState[]): string {
	if (timeSec <= 0) return "On your marks…";
	if (timeSec < 1) return "And they're off!";
	const event = latestEvent(race, timeSec);
	if (event) return describeEvent(race, event);
	return `${race.names[rankDogs(dogs)[0]]} is out in front`;
}

function drawHeader(
	ctx: SKRSContext2D,
	race: Race,
	timeSec: number,
	dogs: DogState[],
): void {
	const finished = timeSec >= race.duration;
	ctx.fillStyle = COLORS.header;
	ctx.fillRect(0, 0, WIDTH, HEADER_HEIGHT);

	ctx.textBaseline = "alphabetic";
	ctx.textAlign = "left";
	ctx.fillStyle = finished ? COLORS.accent : COLORS.title;
	ctx.font = font(700, 19);
	ctx.fillText(finished ? "DOG RACE — FINISHED!" : "DOG RACE", 14, 24);

	ctx.textAlign = "right";
	ctx.fillStyle = COLORS.title;
	ctx.font = font(700, 17);
	ctx.fillText(
		`${Math.min(timeSec, race.duration).toFixed(1)}s`,
		WIDTH - 14,
		24,
	);

	ctx.textAlign = "left";
	ctx.fillStyle = COLORS.subtitle;
	ctx.font = font(600, 13);
	const winner = rankDogs(dogs)[0];
	const line = finished
		? `Winner: ${race.names[winner]} — ${dogs[winner].finishedAt.toFixed(2)}s`
		: commentary(race, timeSec, dogs);
	ctx.fillText(fitText(ctx, line, WIDTH - 28), 14, 44);
}

function drawTeamStripe(ctx: SKRSContext2D, lane: number, team: TeamStyle) {
	ctx.fillStyle = team.hex;
	ctx.fillRect(0, laneTop(lane), TEAM_STRIPE_WIDTH, LANE_HEIGHT);
}

function drawBadge(
	ctx: SKRSContext2D,
	lane: number,
	place: number,
	team: TeamStyle | null,
): void {
	const x = WIDTH - 22;
	const y = laneTop(lane) + LANE_HEIGHT / 2;
	const medal = MEDAL_COLORS[place - 1];

	ctx.beginPath();
	ctx.arc(x, y, 11, 0, Math.PI * 2);
	ctx.fillStyle = team?.hex ?? medal ?? "#4e5058";
	ctx.fill();
	ctx.lineWidth = medal ? 3 : 1.5;
	ctx.strokeStyle = medal ?? COLORS.ink;
	ctx.stroke();

	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	const darkText = team ? team.light : Boolean(medal);
	ctx.fillStyle = darkText ? COLORS.ink : "#ffffff";
	ctx.font = font(700, 12);
	ctx.fillText(String(place), x, y + 1);
}

/** 0 while racing, easing to 1 as a finisher pulls up past the line. */
function settleProgress(dog: DogState, timeSec: number): number {
	if (dog.finishedAt === null) return 0;
	const linear = Math.min(
		1,
		Math.max(0, (timeSec - dog.finishedAt) / RUN_OUT_SEC),
	);
	return 1 - (1 - linear) ** 2;
}

function dogNoseX(dog: DogState, settle: number): number {
	if (dog.finishedAt !== null) return FINISH_X + settle * RUN_OUT_PX;
	return START_NOSE_X + dog.position * PX_PER_METRE;
}

function drawFrame(
	ctx: SKRSContext2D,
	scenery: Canvas,
	race: Race,
	timeSec: number,
	frame: number,
	teamSize: number,
): void {
	const dogs = interpolateAt(race, timeSec);
	const places: number[] = [];
	rankDogs(dogs).forEach((dog, rank) => {
		places[dog] = rank + 1;
	});

	ctx.drawImage(scenery, 0, 0);
	drawHeader(ctx, race, timeSec, dogs);

	// Top lanes first, so nearer (lower) dogs overlap the ones behind.
	dogs.forEach((dog, lane) => {
		const finished = dog.finishedAt !== null;
		if (finished) {
			const team = teamFor(places[lane], teamSize, dogs.length);
			if (team) drawTeamStripe(ctx, lane, team);
			drawBadge(ctx, lane, places[lane], team);
		}

		const settle = settleProgress(dog, timeSec);
		const distance = dog.position + settle * RUN_OUT_METRES;
		ctx.save();
		ctx.translate(
			dogNoseX(dog, settle) - NOSE_OFFSET * DOG_SCALE,
			laneTop(lane) + LANE_HEIGHT - LANE_GROUND,
		);
		ctx.scale(DOG_SCALE, DOG_SCALE);
		drawDog(ctx, {
			coat: COATS[lane % COATS.length],
			vest: VESTS[lane % VESTS.length],
			number: String(lane + 1),
			// Lanes start out of step so the field doesn't move in unison.
			phase: distance / STRIDE_METRES + lane * 0.37,
			settle,
			effect: dog.effect,
			frame,
			stridePx: (STRIDE_METRES * PX_PER_METRE) / DOG_SCALE,
			font,
		});
		ctx.restore();
	});
}

/** A single frame as PNG, e.g. for previews and debugging. */
export function renderStill(
	race: Race,
	timeSec: number,
	options: GifOptions = {},
): Buffer {
	loadFonts();
	const height = canvasHeight(race.names.length);
	const canvas = createCanvas(WIDTH, height);
	const scenery = drawScenery(race.names.map(toLaneLabel), height);
	drawFrame(
		canvas.getContext("2d"),
		scenery,
		race,
		timeSec,
		Math.round(timeSec * (1000 / FRAME_MS)),
		options.teamSize ?? 0,
	);
	return canvas.toBuffer("image/png");
}

function nextTick(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Render the whole race. Yields to the event loop between steps so music
 * playback in the same process keeps flowing while a race renders.
 */
export async function renderRaceGif(
	race: Race,
	options: GifOptions = {},
): Promise<RaceGif> {
	loadFonts();

	const teamSize = options.teamSize ?? 0;
	const height = canvasHeight(race.names.length);
	const canvas = createCanvas(WIDTH, height);
	const ctx = canvas.getContext("2d");
	const scenery = drawScenery(race.names.map(toLaneLabel), height);
	await nextTick();

	// Run on past the last finish so the last dog pulls up too.
	const endSec = race.duration + RUN_OUT_SEC;
	const frameTimes: number[] = [];
	for (let i = 0; (i * FRAME_MS) / 1000 < endSec; i++) {
		frameTimes.push((i * FRAME_MS) / 1000);
	}
	frameTimes.push(endSec);

	const pixels = () => ctx.getImageData(0, 0, WIDTH, height).data;

	// One palette for every frame, sampled across the whole race. The last
	// slot is kept free for "unchanged since the previous frame". Only every
	// PALETTE_PIXEL_STRIDE-th pixel is used: quantizing whole frames would
	// stall the event loop.
	const pixelsPerSample = Math.ceil((WIDTH * height) / PALETTE_PIXEL_STRIDE);
	const sampleData = new Uint8ClampedArray(
		PALETTE_SAMPLES * pixelsPerSample * 4,
	);
	let offset = 0;
	for (let i = 0; i < PALETTE_SAMPLES; i++) {
		const t = (endSec * i) / (PALETTE_SAMPLES - 1);
		drawFrame(ctx, scenery, race, t, i * 3, teamSize);
		const data = pixels();
		for (let p = 0; p < data.length; p += PALETTE_PIXEL_STRIDE * 4) {
			sampleData.set(data.subarray(p, p + 4), offset);
			offset += 4;
		}
		await nextTick();
	}
	const palette = quantize(sampleData.subarray(0, offset), 255, {
		format: "rgb565",
	});
	const transparentIndex = palette.length;
	const gifPalette: Palette = [...palette, [255, 0, 255]];
	await nextTick();

	const gif = GIFEncoder();
	let previous: Uint8Array | null = null;
	let playMs = 0;

	for (const [frame, timeSec] of frameTimes.entries()) {
		drawFrame(ctx, scenery, race, timeSec, frame, teamSize);
		const rgba = pixels();
		await nextTick();
		const indexed = applyPalette(rgba, palette, "rgb565");
		const isFirst = previous === null;
		const isLast = frame === frameTimes.length - 1;

		let data = indexed;
		if (previous) {
			data = new Uint8Array(indexed.length);
			for (let i = 0; i < indexed.length; i++) {
				data[i] = indexed[i] === previous[i] ? transparentIndex : indexed[i];
			}
		}

		const delay = isFirst ? INTRO_MS : isLast ? OUTRO_MS : FRAME_MS;
		if (!isLast) playMs += delay;

		gif.writeFrame(data, WIDTH, height, {
			palette: isFirst ? gifPalette : undefined,
			delay,
			repeat: -1, // play once and stay on the final standings
			transparent: !isFirst,
			transparentIndex,
			dispose: 1, // keep this frame under the next one
		});
		previous = indexed;

		await nextTick();
	}

	gif.finish();
	return {
		buffer: Buffer.from(gif.bytes()),
		playMs,
		frames: frameTimes.length,
	};
}
