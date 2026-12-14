import { describe, expect, it } from "bun:test";
import { gallopPose, type Pose, settlePose } from "./dog-sprite";

const DEG = Math.PI / 180;
const LEG = 7.5;
const SHOULDER_HEIGHT = 15;

/** Height of a front paw above the ground (0 = touching). */
function frontPawHeight(pose: Pose): number {
	const { upper, lower } = pose.frontNear;
	const reach = Math.cos(upper * DEG) * LEG + Math.cos(lower * DEG) * LEG;
	return SHOULDER_HEIGHT - pose.lift - reach;
}

function flatten(pose: Pose): number[] {
	return [
		pose.lift,
		pose.stretch,
		pose.arch,
		...[pose.frontNear, pose.frontFar, pose.hindNear, pose.hindFar].flatMap(
			(leg) => [leg.upper, leg.lower],
		),
	];
}

describe("gallopPose", () => {
	it("loops seamlessly", () => {
		const start = flatten(gallopPose(0));
		const end = flatten(gallopPose(0.9999));
		start.forEach((value, i) => {
			expect(end[i]).toBeCloseTo(value, 1);
		});
	});

	it("changes smoothly between frames, with no pops", () => {
		for (let phase = 0; phase < 1; phase += 0.01) {
			const a = flatten(gallopPose(phase));
			const b = flatten(gallopPose(phase + 0.01));
			a.forEach((value, i) => {
				expect(Math.abs(b[i] - value)).toBeLessThan(12);
			});
		}
	});

	it("is airborne in suspension and lands the front feet on contact", () => {
		expect(gallopPose(0).lift).toBeLessThan(-3); // extended suspension
		expect(gallopPose(0.5).lift).toBeLessThan(-2); // gathered suspension
		expect(Math.abs(frontPawHeight(gallopPose(0.25)))).toBeLessThan(1.5);
	});

	it("stretches out and gathers up through the stride", () => {
		expect(gallopPose(0).stretch).toBeGreaterThan(1.1);
		expect(gallopPose(0.5).stretch).toBeLessThan(0.9);
	});
});

describe("settlePose", () => {
	it("ends standing with all four feet down", () => {
		const standing = settlePose(gallopPose(0.3), 1);
		expect(standing.lift).toBe(0);
		expect(Math.abs(frontPawHeight(standing))).toBeLessThan(0.5);
	});

	it("leaves the gallop untouched when not settling", () => {
		expect(settlePose(gallopPose(0.6), 0)).toEqual(gallopPose(0.6));
	});
});
