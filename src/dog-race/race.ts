/**
 * Dog race simulation.
 *
 * The whole race is simulated up front in fixed simulation steps, and the
 * command only plays the recorded snapshots back. This keeps results
 * independent of Discord latency: a slow message edit drops a frame instead
 * of slowing the dogs down (or making them miss the finish line).
 */

export const RACE_DISTANCE = 100; // metres
export const SIM_STEP_SEC = 0.1;
export const MAX_RACE_SEC = 25;

const BASE_SPEED_MIN = 9; // m/s, the slowest possible "form"
const BASE_SPEED_RANGE = 1.5;
const ACCEL_RATE = 2.5; // how quickly velocity converges to the target speed, 1/s

// Slowly drifting pace noise, so dogs surge and fade instead of jittering.
const PACE_DECAY = 0.94;
const PACE_NOISE = 0.35;
const PACE_LIMIT = 1.8;

// Final kick: past this share of the distance, stamina decides who closes well.
const KICK_START = 0.7;
const KICK_STRENGTH = 1.6;

// Random incidents, per simulation step.
const SPRINT_CHANCE = 0.01;
const STUMBLE_CHANCE = 0.006;
const SPRINT_MULTIPLIER = 1.35;
const SPRINT_SEC = 1.2;
const STUMBLE_MULTIPLIER = 0.3;
const STUMBLE_SEC = 0.7;
const INCIDENT_MIN_POSITION = 8;

const LEAD_EVENT_GAP_SEC = 1;

export type Effect = "sprint" | "stumble";

export interface DogState {
	position: number;
	velocity: number;
	effect: Effect | null;
	finishedAt: number | null;
}

export interface Snapshot {
	time: number;
	dogs: DogState[];
}

export type RaceEventKind = "sprint" | "stumble" | "lead" | "finish";

export interface RaceEvent {
	time: number;
	dog: number;
	kind: RaceEventKind;
	/** Finishing place (1-based), only for `finish` events. */
	place?: number;
}

export interface Race {
	names: string[];
	snapshots: Snapshot[];
	events: RaceEvent[];
	/** Simulated time at which the last dog crossed the line (or the cap). */
	duration: number;
}

interface Runner extends DogState {
	form: number;
	stamina: number;
	pace: number;
	effectUntil: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function toSnapshot(time: number, runners: Runner[]): Snapshot {
	return {
		time,
		dogs: runners.map(({ position, velocity, effect, finishedAt }) => ({
			position,
			velocity,
			effect,
			finishedAt,
		})),
	};
}

/** Dog indices ordered by standing: finishers by time, then by distance. */
export function rankDogs(dogs: readonly DogState[]): number[] {
	return dogs
		.map((_, index) => index)
		.sort((a, b) => {
			const dogA = dogs[a];
			const dogB = dogs[b];
			const aFinished = dogA.finishedAt !== null;
			const bFinished = dogB.finishedAt !== null;

			if (aFinished && bFinished) return dogA.finishedAt - dogB.finishedAt;
			if (aFinished) return -1;
			if (bFinished) return 1;
			return dogB.position - dogA.position;
		});
}

function speedMultiplier(effect: Effect | null): number {
	if (effect === "sprint") return SPRINT_MULTIPLIER;
	if (effect === "stumble") return STUMBLE_MULTIPLIER;
	return 1;
}

export function simulateRace(
	names: string[],
	rng: () => number = Math.random,
): Race {
	const runners: Runner[] = names.map(() => ({
		position: 0,
		velocity: 0,
		effect: null,
		finishedAt: null,
		form: BASE_SPEED_MIN + rng() * BASE_SPEED_RANGE,
		stamina: rng(),
		pace: 0,
		effectUntil: 0,
	}));

	const snapshots: Snapshot[] = [toSnapshot(0, runners)];
	const events: RaceEvent[] = [];
	let leader = -1;
	let lastLeadEventAt = Number.NEGATIVE_INFINITY;
	let finishers = 0;
	let step = 0;
	let time = 0;

	while (time < MAX_RACE_SEC && finishers < runners.length) {
		step++;
		// Derive from the step count so floating point error doesn't accumulate.
		time = Math.round(step * SIM_STEP_SEC * 1000) / 1000;
		const crossed: number[] = [];

		runners.forEach((runner, index) => {
			if (runner.finishedAt !== null) return;

			if (runner.effect !== null && time >= runner.effectUntil) {
				runner.effect = null;
			}

			if (runner.effect === null && runner.position >= INCIDENT_MIN_POSITION) {
				const roll = rng();
				if (roll < SPRINT_CHANCE) {
					runner.effect = "sprint";
					runner.effectUntil = time + SPRINT_SEC;
					events.push({ time, dog: index, kind: "sprint" });
				} else if (roll < SPRINT_CHANCE + STUMBLE_CHANCE) {
					runner.effect = "stumble";
					runner.effectUntil = time + STUMBLE_SEC;
					events.push({ time, dog: index, kind: "stumble" });
				}
			}

			runner.pace = clamp(
				runner.pace * PACE_DECAY + (rng() - 0.5) * 2 * PACE_NOISE,
				-PACE_LIMIT,
				PACE_LIMIT,
			);

			const kick =
				runner.position / RACE_DISTANCE >= KICK_START
					? (runner.stamina - 0.5) * 2 * KICK_STRENGTH
					: 0;
			const target =
				(runner.form + runner.pace + kick) * speedMultiplier(runner.effect);
			runner.velocity +=
				(target - runner.velocity) * Math.min(1, ACCEL_RATE * SIM_STEP_SEC);

			const next = runner.position + runner.velocity * SIM_STEP_SEC;
			if (next >= RACE_DISTANCE) {
				// Interpolate the exact crossing time inside this step.
				const overshootSec = (next - RACE_DISTANCE) / runner.velocity;
				runner.finishedAt = time - overshootSec;
				runner.position = RACE_DISTANCE;
				runner.effect = null;
				crossed.push(index);
				return;
			}
			runner.position = next;
		});

		// Several dogs may cross within one step: place them by exact time.
		crossed.sort((a, b) => runners[a].finishedAt - runners[b].finishedAt);
		for (const dog of crossed) {
			finishers++;
			events.push({ time, dog, kind: "finish", place: finishers });
		}

		const current = rankDogs(runners)[0];
		if (current !== leader) {
			const stillRacing = runners[current].finishedAt === null;
			if (
				leader !== -1 &&
				stillRacing &&
				time - lastLeadEventAt >= LEAD_EVENT_GAP_SEC
			) {
				events.push({ time, dog: current, kind: "lead" });
				lastLeadEventAt = time;
			}
			leader = current;
		}

		snapshots.push(toSnapshot(time, runners));
	}

	return { names, snapshots, events, duration: time };
}

/** How long an incident stays newsworthy for the commentary line. */
const COMMENTARY_SEC = 2.5;

/** The most recent event at most COMMENTARY_SEC old, if any. */
export function latestEvent(race: Race, timeSec: number): RaceEvent | null {
	for (let i = race.events.length - 1; i >= 0; i--) {
		const event = race.events[i];
		if (event.time > timeSec) continue;
		return timeSec - event.time <= COMMENTARY_SEC ? event : null;
	}
	return null;
}

/**
 * Dog states at an arbitrary playback time, interpolated between recorded
 * steps so smooth animations (more frames than steps) don't stutter.
 */
export function interpolateAt(race: Race, timeSec: number): DogState[] {
	const last = race.snapshots.length - 1;
	const exact = clamp(timeSec / SIM_STEP_SEC, 0, last);
	const index = Math.min(Math.floor(exact + 1e-9), last);
	const fraction = exact - index;
	const before = race.snapshots[index].dogs;
	const after = race.snapshots[Math.min(index + 1, last)].dogs;

	return before.map((dog, i) => {
		const next = after[i];
		const finishedAt =
			dog.finishedAt ??
			(next.finishedAt !== null && next.finishedAt <= timeSec
				? next.finishedAt
				: null);
		if (finishedAt !== null) {
			return { ...next, position: RACE_DISTANCE, effect: null, finishedAt };
		}
		return {
			...dog,
			position: dog.position + (next.position - dog.position) * fraction,
			// Never show a dog over the line before its finishing time.
			finishedAt: null,
		};
	});
}

/** The recorded snapshot at (or just before) the given playback time. */
export function snapshotAt(race: Race, timeSec: number): Snapshot {
	const index = Math.floor(timeSec / SIM_STEP_SEC + 1e-9);
	return race.snapshots[clamp(index, 0, race.snapshots.length - 1)];
}
