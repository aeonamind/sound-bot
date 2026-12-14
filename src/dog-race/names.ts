/** Picking who races: parsing, merging, validation and autocomplete. */

export const MIN_DOGS = 2;
export const MAX_DOGS = 16;
export const MAX_NAME_LENGTH = 32;

/** Discord caps autocomplete at 25 choices of at most 100 characters. */
const MAX_CHOICES = 25;
const MAX_CHOICE_LENGTH = 100;

export interface NameChoice {
	name: string;
	value: string;
}

/** Case- and accent-insensitive key, so "Bình" and "binh" are the same dog. */
export function nameKey(name: string): string {
	return name
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.replace(/đ/g, "d")
		.replace(/Đ/g, "D")
		.toLocaleLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

export function parseNames(input: string | null | undefined): string[] {
	if (!input) return [];
	return input
		.split(",")
		.map((name) => name.trim().replace(/\s+/g, " "))
		.filter((name) => name.length > 0);
}

/** Concatenate name lists, dropping later duplicates. */
export function mergeNames(...lists: string[][]): string[] {
	const seen = new Set<string>();
	const merged: string[] = [];
	for (const name of lists.flat()) {
		const key = nameKey(name);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(name);
	}
	return merged;
}

export interface VoiceMember {
	displayName: string;
	username: string;
}

/**
 * Display names of the people in a voice channel. Two people sharing a
 * display name are told apart by their username.
 */
export function voiceMemberNames(members: VoiceMember[]): string[] {
	const counts = new Map<string, number>();
	for (const member of members) {
		const key = nameKey(member.displayName);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return members.map((member) =>
		counts.get(nameKey(member.displayName)) > 1
			? `${member.displayName} (${member.username})`
			: member.displayName,
	);
}

export function validateNames(names: string[]): string | null {
	if (names.length < MIN_DOGS) {
		return `A race needs at least ${MIN_DOGS} dogs. Join a voice channel with your friends, or list names separated by commas.`;
	}
	if (names.length > MAX_DOGS) {
		return `Maximum ${MAX_DOGS} dogs allowed per race (got ${names.length}).`;
	}
	const tooLong = names.find((name) => name.length > MAX_NAME_LENGTH);
	if (tooLong) {
		return `Dog names can be at most ${MAX_NAME_LENGTH} characters long: "${tooLong.slice(0, MAX_NAME_LENGTH)}…"`;
	}
	if (new Set(names.map(nameKey)).size !== names.length) {
		return "Each dog must have a unique name.";
	}
	return null;
}

/**
 * Autocomplete for the comma-separated `dogs` option. Every suggestion is
 * the full field value (what the user already typed plus a completion), so
 * picking one and typing on keeps working.
 */
export function suggestNames(
	input: string,
	voiceNames: string[],
): NameChoice[] {
	const parts = input.split(",");
	const fragment = parts.pop().trim();
	const chosen = parseNames(parts.join(","));
	const chosenKeys = new Set(chosen.map(nameKey));
	const fragmentKey = nameKey(fragment);

	const remaining = voiceNames.filter((name) => !chosenKeys.has(nameKey(name)));
	const matching = remaining.filter((name) =>
		nameKey(name).includes(fragmentKey),
	);
	const withChosen = (names: string[]) => [...chosen, ...names].join(", ");

	const values: string[] = [];
	// What was typed comes first, so Enter never swaps it for a suggestion.
	if (input.trim().length > 0) values.push(withChosen(parseNames(fragment)));
	if (fragmentKey.length === 0 && remaining.length > 1) {
		values.push(withChosen(remaining));
	}
	for (const name of matching) values.push(withChosen([name]));

	const unique = [...new Set(values)].filter(
		(value) => value.length > 0 && value.length <= MAX_CHOICE_LENGTH,
	);
	return unique.slice(0, MAX_CHOICES).map((value) => ({ name: value, value }));
}

/** Chunk the finishing order into teams; the last team takes the remainder. */
export function splitIntoTeams<T>(order: T[], teamSize: number): T[][] {
	const teams: T[][] = [];
	for (let i = 0; i < order.length; i += teamSize) {
		teams.push(order.slice(i, i + teamSize));
	}
	return teams;
}
