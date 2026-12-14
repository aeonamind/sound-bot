/**
 * A side-on cartoon racing dog with a rotary gallop.
 *
 * The gallop blends four key poses (after the rotary gallop of dogs and
 * other carnivores): extended suspension, front contact, gathered
 * suspension, hind contact. The spine stretches and squashes through the
 * stride, the head and ears lag behind the body's bounce (follow-through),
 * and the near and far legs are slightly out of step.
 *
 * Coordinates: origin on the ground under the chest, x towards the nose,
 * y down (canvas convention). One unit is one pixel at scale 1.
 */
import type { SKRSContext2D } from "@napi-rs/canvas";

export interface Coat {
	base: string;
	shade: string;
	light: string;
	marking: "none" | "chest" | "socks" | "spots" | "blaze";
	spots?: string;
}

export const COATS: Coat[] = [
	{ base: "#d9a441", shade: "#b07f2c", light: "#f2cf86", marking: "chest" }, // golden
	{ base: "#3a3633", shade: "#24211f", light: "#66605b", marking: "chest" }, // black
	{
		base: "#f4f1ea",
		shade: "#cfc8ba",
		light: "#ffffff",
		marking: "spots",
		spots: "#2a2622",
	}, // dalmatian
	{ base: "#8a5a32", shade: "#6a4224", light: "#b07d50", marking: "socks" }, // brown
	{ base: "#8c96a3", shade: "#6c7682", light: "#b4bcc6", marking: "chest" }, // blue grey
	{ base: "#efdcb4", shade: "#cdb78b", light: "#fbf0d8", marking: "none" }, // cream
	{ base: "#5c3a22", shade: "#432916", light: "#7f5636", marking: "blaze" }, // chocolate
	{ base: "#c0703a", shade: "#94522a", light: "#e0a070", marking: "chest" }, // red fawn
	{ base: "#cfae80", shade: "#a88a5f", light: "#ead2ad", marking: "socks" }, // sand
	{
		base: "#f2ece2",
		shade: "#d3c9b8",
		light: "#ffffff",
		marking: "spots",
		spots: "#6b3f22",
	}, // liver spotted
];

export interface Vest {
	color: string;
	text: string;
	stripes?: string;
}

/** Racing jackets by lane, in the spirit of greyhound trap colours. */
export const VESTS: Vest[] = [
	{ color: "#d63a3a", text: "#ffffff" },
	{ color: "#2f6fd6", text: "#ffffff" },
	{ color: "#f2f2f2", text: "#1b1b1b" },
	{ color: "#262626", text: "#ffffff" },
	{ color: "#f08a24", text: "#1b1b1b" },
	{ color: "#262626", text: "#ffffff", stripes: "#f2f2f2" },
	{ color: "#2e9e5b", text: "#ffffff" },
	{ color: "#f2c230", text: "#1b1b1b" },
	{ color: "#8e44ad", text: "#ffffff" },
	{ color: "#e86fa8", text: "#1b1b1b" },
	{ color: "#16a2a8", text: "#ffffff" },
	{ color: "#7a4a2a", text: "#ffffff" },
];

const OUTLINE = "#1d140e";
const OUTLINE_WIDTH = 2.2;
const SOCK = "#f7f3ea";
const TONGUE = "#e86a7a";
const DUST = "#e9dcc0";
const SHADOW = "rgba(0, 0, 0, 0.24)";

const UPPER_LEG = 7.5;
const LOWER_LEG = 7.5;
const SHOULDER_HEIGHT = 15;
const BODY_LENGTH = 17;

/** Distance from the origin to the tip of the nose, at scale 1. */
export const NOSE_OFFSET = 24;

const DEG = Math.PI / 180;

/** Leg angles in degrees from straight down; positive points forward. */
interface Leg {
	upper: number;
	lower: number;
}

export interface Pose {
	/** Body height offset; negative is up (airborne). */
	lift: number;
	/** Spine length multiplier: >1 stretched, <1 gathered. */
	stretch: number;
	/** How far the back arches up, in pixels. */
	arch: number;
	frontNear: Leg;
	frontFar: Leg;
	hindNear: Leg;
	hindFar: Leg;
}

const KEY_POSES: Pose[] = [
	// Extended suspension: stretched long, fronts reaching, hinds trailing.
	{
		lift: -4,
		stretch: 1.16,
		arch: -1,
		frontNear: { upper: 60, lower: 78 },
		frontFar: { upper: 48, lower: 66 },
		hindNear: { upper: -55, lower: -78 },
		hindFar: { upper: -44, lower: -66 },
	},
	// Front contact: fronts planted, hinds swinging forward folded.
	{
		lift: 0,
		stretch: 1,
		arch: 0.5,
		frontNear: { upper: 8, lower: 4 },
		frontFar: { upper: 28, lower: 22 },
		hindNear: { upper: 22, lower: -48 },
		hindFar: { upper: 10, lower: -60 },
	},
	// Gathered suspension: back arched, fronts tucked back, hinds under belly.
	// Kept a little open so the legs don't knot together at small sizes.
	{
		lift: -2.5,
		stretch: 0.86,
		arch: 3.5,
		frontNear: { upper: -24, lower: -96 },
		frontFar: { upper: -16, lower: -84 },
		hindNear: { upper: 38, lower: 22 },
		hindFar: { upper: 30, lower: 12 },
	},
	// Hind contact: hinds planted and pushing, fronts swinging forward.
	{
		lift: 1,
		stretch: 0.95,
		arch: 1.5,
		frontNear: { upper: 42, lower: -30 },
		frontFar: { upper: 30, lower: -52 },
		hindNear: { upper: -14, lower: -8 },
		hindFar: { upper: 4, lower: 2 },
	},
];

const STANDING: Pose = {
	lift: 0,
	stretch: 1,
	arch: 0,
	frontNear: { upper: 4, lower: 0 },
	frontFar: { upper: -4, lower: -2 },
	hindNear: { upper: 6, lower: -6 },
	hindFar: { upper: -4, lower: -10 },
};

/** Cyclic Catmull-Rom: smooth arcs through every key value. */
function catmullRom(
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	t: number,
): number {
	const t2 = t * t;
	const t3 = t2 * t;
	return (
		0.5 *
		(2 * p1 +
			(-p0 + p2) * t +
			(2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
			(-p0 + 3 * p1 - 3 * p2 + p3) * t3)
	);
}

function wrap(phase: number): number {
	return ((phase % 1) + 1) % 1;
}

function sample(pick: (pose: Pose) => number, phase: number): number {
	const n = KEY_POSES.length;
	const scaled = wrap(phase) * n;
	const i = Math.floor(scaled);
	const t = scaled - i;
	const at = (k: number) => pick(KEY_POSES[(((i + k) % n) + n) % n]);
	return catmullRom(at(-1), at(0), at(1), at(2), t);
}

function sampleLeg(pick: (pose: Pose) => Leg, phase: number): Leg {
	return {
		upper: sample((pose) => pick(pose).upper, phase),
		lower: sample((pose) => pick(pose).lower, phase),
	};
}

/** Far legs run a touch behind the near ones, as in a real gallop. */
const FAR_LEG_LAG = 0.07;

export function gallopPose(phase: number): Pose {
	return {
		lift: sample((pose) => pose.lift, phase),
		stretch: sample((pose) => pose.stretch, phase),
		arch: sample((pose) => pose.arch, phase),
		frontNear: sampleLeg((pose) => pose.frontNear, phase),
		frontFar: sampleLeg((pose) => pose.frontNear, phase - FAR_LEG_LAG),
		hindNear: sampleLeg((pose) => pose.hindNear, phase),
		hindFar: sampleLeg((pose) => pose.hindNear, phase - FAR_LEG_LAG),
	};
}

function mix(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function mixLeg(a: Leg, b: Leg, t: number): Leg {
	return { upper: mix(a.upper, b.upper, t), lower: mix(a.lower, b.lower, t) };
}

/** Blend a gallop into the standing pose (t = 1 is fully standing). */
export function settlePose(pose: Pose, t: number): Pose {
	return {
		lift: mix(pose.lift, STANDING.lift, t),
		stretch: mix(pose.stretch, STANDING.stretch, t),
		arch: mix(pose.arch, STANDING.arch, t),
		frontNear: mixLeg(pose.frontNear, STANDING.frontNear, t),
		frontFar: mixLeg(pose.frontFar, STANDING.frontFar, t),
		hindNear: mixLeg(pose.hindNear, STANDING.hindNear, t),
		hindFar: mixLeg(pose.hindFar, STANDING.hindFar, t),
	};
}

export interface DogDrawOptions {
	coat: Coat;
	vest: Vest;
	number: string;
	/** Position in the stride cycle, 0..1. */
	phase: number;
	/** 0 = galloping, 1 = standing still after the finish. */
	settle: number;
	effect: "sprint" | "stumble" | null;
	frame: number;
	/** How far the ground slides back per stride, for dust drift. */
	stridePx: number;
	font: (weight: number, size: number) => string;
}

interface Point {
	x: number;
	y: number;
}

function legJoints(root: Point, leg: Leg): [Point, Point] {
	const knee = {
		x: root.x + Math.sin(leg.upper * DEG) * UPPER_LEG,
		y: root.y + Math.cos(leg.upper * DEG) * UPPER_LEG,
	};
	const paw = {
		x: knee.x + Math.sin(leg.lower * DEG) * LOWER_LEG,
		y: knee.y + Math.cos(leg.lower * DEG) * LOWER_LEG,
	};
	return [knee, paw];
}

function strokeLeg(
	ctx: SKRSContext2D,
	root: Point,
	leg: Leg,
	color: string,
	extra: number,
	sock: boolean,
): void {
	const [knee, paw] = legJoints(root, leg);
	ctx.strokeStyle = color;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.lineWidth = 4.2 + extra;
	ctx.beginPath();
	ctx.moveTo(root.x, root.y);
	ctx.lineTo(knee.x, knee.y);
	ctx.stroke();
	ctx.lineWidth = 3 + extra;
	ctx.beginPath();
	ctx.moveTo(knee.x, knee.y);
	ctx.lineTo(paw.x, paw.y);
	ctx.stroke();

	if (sock && extra === 0) {
		ctx.strokeStyle = SOCK;
		ctx.beginPath();
		ctx.moveTo(mix(knee.x, paw.x, 0.55), mix(knee.y, paw.y, 0.55));
		ctx.lineTo(paw.x, paw.y);
		ctx.stroke();
	}
}

function drawLeg(
	ctx: SKRSContext2D,
	root: Point,
	leg: Leg,
	color: string,
	sock: boolean,
): void {
	strokeLeg(ctx, root, leg, OUTLINE, OUTLINE_WIDTH, false);
	strokeLeg(ctx, root, leg, color, 0, sock);
}

interface Skeleton {
	chest: Point;
	hips: Point;
	head: Point;
	shoulder: Point;
	hip: Point;
	arch: number;
}

function skeleton(pose: Pose, headLag: number): Skeleton {
	const chest = { x: 0, y: -SHOULDER_HEIGHT - 3 + pose.lift };
	const hips = {
		x: -BODY_LENGTH * pose.stretch,
		y: -SHOULDER_HEIGHT - 2.5 + pose.lift,
	};
	return {
		chest,
		hips,
		// Stretched forward, about level with the back, as in a full gallop.
		head: { x: chest.x + 11.5, y: chest.y - 6.5 + headLag },
		shoulder: { x: chest.x + 1.5, y: chest.y + 3 },
		hip: { x: hips.x - 0.5, y: hips.y + 2.5 },
		arch: pose.arch,
	};
}

function bodyPath(ctx: SKRSContext2D, s: Skeleton): void {
	const { chest, hips } = s;
	const midX = (chest.x + hips.x) / 2;
	ctx.beginPath();
	ctx.moveTo(chest.x, chest.y - 7);
	// Back line, arching up when the dog gathers.
	ctx.quadraticCurveTo(
		midX,
		Math.min(chest.y, hips.y) - 7.5 - s.arch,
		hips.x,
		hips.y - 6.5,
	);
	ctx.ellipse(hips.x, hips.y, 7, 6.5, 0, -Math.PI / 2, Math.PI / 2, true);
	// Belly with a racing dog's tuck-up.
	ctx.quadraticCurveTo(
		midX,
		chest.y + 1.5 - s.arch * 0.5,
		chest.x,
		chest.y + 7.5,
	);
	ctx.ellipse(chest.x, chest.y, 8, 7.5, 0, Math.PI / 2, -Math.PI / 2, true);
	ctx.closePath();
}

function neckPath(ctx: SKRSContext2D, s: Skeleton): void {
	ctx.beginPath();
	ctx.moveTo(s.chest.x + 1, s.chest.y - 6.5);
	ctx.lineTo(s.head.x - 3.5, s.head.y - 3);
	ctx.lineTo(s.head.x + 1, s.head.y + 4);
	ctx.lineTo(s.chest.x + 7.5, s.chest.y + 1.5);
	ctx.closePath();
}

function headPaths(ctx: SKRSContext2D, s: Skeleton): void {
	ctx.beginPath();
	ctx.arc(s.head.x, s.head.y, 5.6, 0, Math.PI * 2);
	ctx.moveTo(s.head.x + 11, s.head.y + 1.6);
	ctx.ellipse(s.head.x + 5.5, s.head.y + 1.6, 5.5, 3.2, 0.08, 0, Math.PI * 2);
}

function earPath(ctx: SKRSContext2D, s: Skeleton, flop: number, far: boolean) {
	const root = { x: s.head.x - 2 + (far ? 1.2 : 0), y: s.head.y - 4.2 };
	ctx.save();
	ctx.translate(root.x, root.y);
	// Swept back along the head by the wind; flops with the bounce.
	ctx.rotate(1.85 + flop);
	ctx.beginPath();
	ctx.ellipse(0, 3.6, 2.2, 4.2, 0, 0, Math.PI * 2);
	ctx.restore();
}

function tailPath(ctx: SKRSContext2D, s: Skeleton, wave: number): void {
	const base = { x: s.hips.x - 5.5, y: s.hips.y - 4 };
	ctx.beginPath();
	ctx.moveTo(base.x, base.y);
	ctx.quadraticCurveTo(
		base.x - 7,
		base.y - 3 + wave * 0.5,
		base.x - 13,
		base.y - 4 + wave,
	);
}

/** Draw the dog with its origin at the current transform. */
export function drawDog(ctx: SKRSContext2D, options: DogDrawOptions): void {
	const { coat, phase, settle, effect, frame } = options;
	const running = settle < 1;
	const pose = settlePose(gallopPose(phase), settle);
	// Follow-through: the head and ears react to the body's bounce late.
	const lagged = settlePose(gallopPose(phase - 0.12), settle);
	const headLag = (lagged.lift - pose.lift) * 0.6 + lagged.lift * 0.15;
	const earFlop = running
		? (gallopPose(phase - 0.2).lift - pose.lift) * 0.18
		: Math.sin(frame * 0.5) * 0.08;
	const tailWave = running
		? Math.sin(phase * Math.PI * 2) * 2.5
		: Math.sin(frame * 1.3) * 3;
	const s = skeleton(pose, headLag);
	const socks = coat.marking === "socks";

	drawGroundShadow(ctx, s, pose);
	if (running) drawDust(ctx, phase, settle, options.stridePx);

	ctx.save();
	if (effect === "stumble") {
		ctx.translate(s.chest.x, s.chest.y);
		ctx.rotate(Math.sin(frame * 1.7) * 0.22 + 0.25);
		ctx.translate(-s.chest.x, -s.chest.y);
	}

	if (effect === "sprint") drawSpeedLines(ctx, s, frame);

	// Far side first, in shade.
	drawLeg(ctx, s.shoulder, pose.frontFar, coat.shade, socks);
	drawLeg(ctx, s.hip, pose.hindFar, coat.shade, socks);
	ctx.fillStyle = coat.shade;
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = OUTLINE_WIDTH;
	earPath(ctx, s, earFlop * 0.8, true);
	ctx.stroke();
	ctx.fill();

	// Tail: outline then colour.
	ctx.lineCap = "round";
	tailPath(ctx, s, tailWave);
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = 3 + OUTLINE_WIDTH;
	ctx.stroke();
	ctx.strokeStyle = coat.base;
	ctx.lineWidth = 3;
	ctx.stroke();

	// Body, neck and head share one outline pass, then one fill pass, so
	// the outline wraps the whole silhouette without inner seams.
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = OUTLINE_WIDTH * 2;
	ctx.lineJoin = "round";
	for (const path of [bodyPath, neckPath, headPaths]) {
		path(ctx, s);
		ctx.stroke();
	}
	ctx.fillStyle = coat.base;
	for (const path of [bodyPath, neckPath, headPaths]) {
		path(ctx, s);
		ctx.fill();
	}

	drawBodyDetails(ctx, s, options);
	drawHeadDetails(ctx, s, options, running, earFlop);

	// Near legs over the body.
	drawLeg(ctx, s.hip, pose.hindNear, coat.base, socks);
	drawLeg(ctx, s.shoulder, pose.frontNear, coat.base, socks);

	if (effect === "stumble") drawDizzyStars(ctx, s, frame);
	ctx.restore();
}

function drawGroundShadow(ctx: SKRSContext2D, s: Skeleton, pose: Pose): void {
	const airborne = Math.max(0, -pose.lift);
	ctx.fillStyle = SHADOW;
	ctx.beginPath();
	ctx.ellipse(
		(s.chest.x + s.hips.x) / 2,
		0.5,
		15 - airborne * 0.8,
		2.4,
		0,
		0,
		Math.PI * 2,
	);
	ctx.fill();
}

/** Puffs kicked up where paws strike, drifting back with the ground. */
function drawDust(
	ctx: SKRSContext2D,
	phase: number,
	settle: number,
	stridePx: number,
): void {
	const strikes = [
		{ at: 0.25, x: 2 },
		{ at: 0.75, x: -BODY_LENGTH + 1 },
	];
	for (const strike of strikes) {
		const age = wrap(phase - strike.at);
		if (age > 0.4) continue;
		const t = age / 0.4;
		ctx.globalAlpha = 0.55 * (1 - t) * (1 - settle);
		ctx.fillStyle = DUST;
		for (let i = 0; i < 2; i++) {
			ctx.beginPath();
			ctx.arc(
				strike.x - age * stridePx - i * 3.5,
				-1.5 - t * 3 - i,
				1.6 + t * 2.6 - i * 0.6,
				0,
				Math.PI * 2,
			);
			ctx.fill();
		}
	}
	ctx.globalAlpha = 1;
}

function drawSpeedLines(ctx: SKRSContext2D, s: Skeleton, frame: number): void {
	ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
	ctx.lineWidth = 1.6;
	ctx.lineCap = "round";
	for (let i = 0; i < 3; i++) {
		const shift = (frame * 6 + i * 9) % 14;
		const x = s.hips.x - 14 - shift;
		const y = s.chest.y - 6 + i * 6;
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(x - 10, y);
		ctx.stroke();
	}
}

function drawBodyDetails(
	ctx: SKRSContext2D,
	s: Skeleton,
	options: DogDrawOptions,
): void {
	const { coat, vest } = options;
	ctx.save();
	bodyPath(ctx, s);
	ctx.clip();

	// Shade under the belly, highlight along the back.
	ctx.fillStyle = coat.shade;
	ctx.beginPath();
	ctx.ellipse(
		(s.chest.x + s.hips.x) / 2,
		s.chest.y + 9,
		16,
		5,
		0,
		0,
		Math.PI * 2,
	);
	ctx.fill();

	if (coat.marking === "chest") {
		ctx.fillStyle = SOCK;
		ctx.beginPath();
		ctx.ellipse(s.chest.x + 5, s.chest.y + 3, 4, 5.5, -0.3, 0, Math.PI * 2);
		ctx.fill();
	}
	if (coat.marking === "spots" && coat.spots) {
		ctx.fillStyle = coat.spots;
		const spots: [number, number, number][] = [
			[0.2, -3, 1.6],
			[0.55, -4, 1.3],
			[0.75, 1, 1.5],
			[0.95, -2, 1.2],
		];
		for (const [along, dy, r] of spots) {
			ctx.beginPath();
			ctx.arc(
				mix(s.chest.x, s.hips.x, along),
				s.chest.y + dy,
				r,
				0,
				Math.PI * 2,
			);
			ctx.fill();
		}
	}

	// Racing jacket with the lane number.
	const left = s.hips.x + 1;
	const right = s.chest.x - 3;
	const top = Math.min(s.chest.y, s.hips.y) - 10 - s.arch;
	const bottom = s.chest.y + 4.5;
	ctx.fillStyle = vest.color;
	ctx.fillRect(left, top, right - left, bottom - top);
	if (vest.stripes) {
		ctx.fillStyle = vest.stripes;
		for (let x = left + 2; x < right; x += 5)
			ctx.fillRect(x, top, 2, bottom - top);
	}
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = 1.2;
	ctx.beginPath();
	ctx.moveTo(left, top);
	ctx.lineTo(left, bottom);
	ctx.moveTo(right, top);
	ctx.lineTo(right, bottom);
	ctx.stroke();

	const numberX = (left + right) / 2;
	const numberY = (top + bottom) / 2 + 1.5;
	if (vest.stripes) {
		// A solid patch so the number survives the stripes.
		ctx.fillStyle = vest.color;
		ctx.fillRect(numberX - 4, numberY - 4.5, 8, 9);
	}
	ctx.fillStyle = vest.text;
	ctx.font = options.font(800, 8);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(options.number, numberX, numberY);

	// Back highlight.
	ctx.strokeStyle = coat.light;
	ctx.globalAlpha = 0.6;
	ctx.lineWidth = 1.4;
	ctx.beginPath();
	ctx.moveTo(s.chest.x + 2, s.chest.y - 5.5);
	ctx.quadraticCurveTo(
		s.chest.x + 5,
		s.chest.y - 4,
		s.chest.x + 6,
		s.chest.y - 1,
	);
	ctx.stroke();
	ctx.globalAlpha = 1;
	ctx.restore();
}

function drawHeadDetails(
	ctx: SKRSContext2D,
	s: Skeleton,
	options: DogDrawOptions,
	running: boolean,
	earFlop: number,
): void {
	const { coat, frame } = options;
	const { head } = s;

	ctx.fillStyle = coat.light;
	ctx.beginPath();
	ctx.ellipse(head.x + 6.5, head.y + 2.6, 4, 1.8, 0.08, 0, Math.PI * 2);
	ctx.fill();
	if (coat.marking === "blaze") {
		ctx.fillStyle = SOCK;
		ctx.beginPath();
		ctx.ellipse(head.x + 3, head.y - 1.5, 4.5, 1.3, 0.25, 0, Math.PI * 2);
		ctx.fill();
	}

	// Tongue out and flapping while running, a happy pant once stopped.
	const flap = running
		? Math.sin(frame * 2.1) * 0.8
		: Math.sin(frame * 0.9) * 0.4;
	ctx.fillStyle = TONGUE;
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.ellipse(
		head.x + 6.5,
		head.y + 5.2 + flap * 0.3,
		1.8,
		2.6,
		0.4 + flap * 0.15,
		0,
		Math.PI * 2,
	);
	ctx.fill();
	ctx.stroke();

	// Nose and eye with a catch-light.
	ctx.fillStyle = OUTLINE;
	ctx.beginPath();
	ctx.ellipse(head.x + 10.8, head.y + 0.6, 1.9, 1.6, 0, 0, Math.PI * 2);
	ctx.fill();
	ctx.beginPath();
	ctx.arc(head.x + 1.8, head.y - 1.4, 1.35, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = "#ffffff";
	ctx.beginPath();
	ctx.arc(head.x + 2.2, head.y - 1.9, 0.5, 0, Math.PI * 2);
	ctx.fill();

	// Near ear, flopping with the bounce.
	ctx.fillStyle = coat.shade;
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = OUTLINE_WIDTH * 0.8;
	earPath(ctx, s, earFlop, false);
	ctx.stroke();
	ctx.fill();
}

function drawDizzyStars(ctx: SKRSContext2D, s: Skeleton, frame: number): void {
	ctx.fillStyle = "#ffd54f";
	ctx.strokeStyle = OUTLINE;
	ctx.lineWidth = 0.8;
	for (let i = 0; i < 3; i++) {
		const angle = frame * 0.8 + (i * Math.PI * 2) / 3;
		const x = s.head.x + Math.cos(angle) * 8;
		const y = s.head.y - 9 + Math.sin(angle) * 2.5;
		ctx.beginPath();
		for (let p = 0; p < 10; p++) {
			const r = p % 2 === 0 ? 2.4 : 1;
			const a = (p * Math.PI) / 5 - Math.PI / 2;
			ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
		}
		ctx.closePath();
		ctx.fill();
		ctx.stroke();
	}
}
