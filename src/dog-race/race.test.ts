import { describe, expect, it } from "bun:test";
import {
	type DogState,
	interpolateAt,
	MAX_RACE_SEC,
	RACE_DISTANCE,
	rankDogs,
	SIM_STEP_SEC,
	simulateRace,
	snapshotAt,
} from "./race";
import { seeded } from "./test-utils";

const NAMES = ["Buddy", "Max", "Rex", "Luna", "Milo"];

function dog(partial: Partial<DogState>): DogState {
	return {
		position: 0,
		velocity: 0,
		effect: null,
		finishedAt: null,
		...partial,
	};
}

describe("simulateRace", () => {
	it("gets every dog over the line in a race of sensible length", () => {
		for (let seed = 1; seed <= 300; seed++) {
			const race = simulateRace(NAMES, seeded(seed));
			const last = race.snapshots[race.snapshots.length - 1];

			for (const state of last.dogs) {
				expect(state.finishedAt).not.toBeNull();
				expect(state.position).toBe(RACE_DISTANCE);
			}
			expect(race.duration).toBeLessThan(MAX_RACE_SEC);
			expect(race.duration).toBeGreaterThan(7);
			expect(race.duration).toBeLessThan(16);
		}
	});

	it("records finishing places in order of finishing time", () => {
		for (let seed = 1; seed <= 100; seed++) {
			const race = simulateRace(NAMES, seeded(seed));
			const last = race.snapshots[race.snapshots.length - 1];
			const finishes = race.events.filter((event) => event.kind === "finish");

			expect(finishes.map((event) => event.place)).toEqual([1, 2, 3, 4, 5]);
			expect(finishes.map((event) => event.dog)).toEqual(rankDogs(last.dogs));
		}
	});

	it("is reproducible with the same random source", () => {
		const a = simulateRace(NAMES, seeded(42));
		const b = simulateRace(NAMES, seeded(42));
		expect(a.events).toEqual(b.events);
		expect(a.duration).toBe(b.duration);
	});

	it("doesn't always crown the same lane", () => {
		const winners = new Set<number>();
		for (let seed = 1; seed <= 100; seed++) {
			const race = simulateRace(NAMES, seeded(seed));
			winners.add(race.events.find((event) => event.place === 1).dog);
		}
		expect(winners.size).toBe(NAMES.length);
	});
});

describe("snapshotAt", () => {
	const race = simulateRace(NAMES, seeded(7));

	it("clamps to the recorded range", () => {
		expect(snapshotAt(race, -1)).toBe(race.snapshots[0]);
		expect(snapshotAt(race, 999)).toBe(
			race.snapshots[race.snapshots.length - 1],
		);
	});

	it("picks the step at or before the requested time", () => {
		expect(snapshotAt(race, 3 * SIM_STEP_SEC).time).toBeCloseTo(0.3);
		expect(snapshotAt(race, 0.35).time).toBeCloseTo(0.3);
	});
});

describe("interpolateAt", () => {
	const race = simulateRace(NAMES, seeded(13));

	it("moves every dog forward smoothly between recorded steps", () => {
		let previous = interpolateAt(race, 0);
		for (let t = 0.04; t <= race.duration + 0.5; t += 0.04) {
			const dogs = interpolateAt(race, t);
			dogs.forEach((dog, i) => {
				expect(dog.position).toBeGreaterThanOrEqual(previous[i].position);
				expect(dog.position - previous[i].position).toBeLessThan(1.5);
			});
			previous = dogs;
		}
	});

	it("only shows a dog finished once its finishing time has passed", () => {
		const finish = race.events.find((event) => event.kind === "finish");
		const { finishedAt } = race.snapshots.at(-1).dogs[finish.dog];

		expect(
			interpolateAt(race, finishedAt - 0.01)[finish.dog].finishedAt,
		).toBeNull();
		expect(interpolateAt(race, finishedAt + 0.01)[finish.dog].finishedAt).toBe(
			finishedAt,
		);
	});
});

describe("rankDogs", () => {
	it("puts finishers first by time, then runners by distance", () => {
		const order = rankDogs([
			dog({ position: 40 }),
			dog({ position: RACE_DISTANCE, finishedAt: 9.9 }),
			dog({ position: 70 }),
			dog({ position: RACE_DISTANCE, finishedAt: 9.5 }),
		]);
		expect(order).toEqual([3, 1, 2, 0]);
	});
});
