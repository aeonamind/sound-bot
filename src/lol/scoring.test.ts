import { describe, expect, it } from "bun:test";
import { checkScorable, isFeastAndFeed, scoreMatch } from "./scoring";
import type { Match, Participant, TeamPosition } from "./types";

const POSITIONS: TeamPosition[] = [
	"TOP",
	"JUNGLE",
	"MIDDLE",
	"BOTTOM",
	"UTILITY",
];

/** Average-ish line per role for a 30 min game. */
const BASE: Record<string, Partial<Participant>> = {
	TOP: {
		kills: 4,
		deaths: 4,
		assists: 4,
		totalMinionsKilled: 210,
		neutralMinionsKilled: 4,
		visionScore: 18,
		totalDamageDealtToChampions: 18000,
	},
	JUNGLE: {
		kills: 5,
		deaths: 4,
		assists: 8,
		totalMinionsKilled: 30,
		neutralMinionsKilled: 160,
		visionScore: 30,
		totalDamageDealtToChampions: 15000,
	},
	MIDDLE: {
		kills: 6,
		deaths: 4,
		assists: 6,
		totalMinionsKilled: 230,
		neutralMinionsKilled: 8,
		visionScore: 20,
		totalDamageDealtToChampions: 22000,
	},
	BOTTOM: {
		kills: 7,
		deaths: 4,
		assists: 5,
		totalMinionsKilled: 250,
		neutralMinionsKilled: 4,
		visionScore: 15,
		totalDamageDealtToChampions: 24000,
	},
	UTILITY: {
		kills: 1,
		deaths: 5,
		assists: 14,
		totalMinionsKilled: 30,
		neutralMinionsKilled: 0,
		visionScore: 70,
		totalDamageDealtToChampions: 8000,
	},
};

function player(
	team: 100 | 200,
	pos: TeamPosition,
	over: Partial<Participant> = {},
): Participant {
	return {
		puuid: `${team}-${pos}`,
		riotIdGameName: `${team}-${pos}`,
		championName: `Champ${pos}`,
		teamId: team,
		teamPosition: pos,
		win: team === 100,
		kills: 0,
		deaths: 0,
		assists: 0,
		totalMinionsKilled: 0,
		neutralMinionsKilled: 0,
		visionScore: 0,
		totalTimeSpentDead: 120,
		totalDamageDealtToChampions: 0,
		goldEarned: 10000,
		...BASE[pos],
		...over,
	};
}

function makeMatch(
	overrides: Record<string, Partial<Participant>> = {},
	info: Partial<Match["info"]> = {},
): Match {
	const participants = [100, 200].flatMap((team) =>
		POSITIONS.map((pos) =>
			player(team as 100 | 200, pos, overrides[`${team}-${pos}`]),
		),
	);
	return {
		metadata: {
			matchId: "VN2_123456",
			participants: participants.map((p) => p.puuid),
		},
		info: {
			gameCreation: 1_700_000_000_000,
			gameDuration: 1800,
			gameEndTimestamp: 1_700_001_800_000,
			gameMode: "CLASSIC",
			mapId: 11,
			queueId: 420,
			participants,
			...info,
		},
	};
}

describe("checkScorable", () => {
	it("accepts ranked SR games", () => {
		expect(checkScorable(makeMatch()).ok).toBe(true);
	});

	it("rejects remakes, short games and other modes", () => {
		expect(
			checkScorable(
				makeMatch({ "100-TOP": { gameEndedInEarlySurrender: true } }),
			).ok,
		).toBe(false);
		expect(checkScorable(makeMatch({}, { gameDuration: 200 })).ok).toBe(false);
		expect(checkScorable(makeMatch({}, { mapId: 12, queueId: 450 })).ok).toBe(
			false,
		);
	});
});

describe("scoreMatch", () => {
	it("picks the feeder as gà and the carry as MVP", () => {
		const match = makeMatch({
			"100-MIDDLE": {
				kills: 1,
				deaths: 12,
				assists: 2,
				totalMinionsKilled: 120,
				totalDamageDealtToChampions: 7000,
				totalTimeSpentDead: 500,
			},
			"100-BOTTOM": {
				kills: 15,
				deaths: 1,
				assists: 6,
				totalMinionsKilled: 290,
				totalDamageDealtToChampions: 40000,
				totalTimeSpentDead: 20,
			},
		});
		const report = scoreMatch(match, ["100-MIDDLE", "100-BOTTOM", "100-TOP"]);

		expect(report.ga?.puuid).toBe("100-MIDDLE");
		expect(report.mvp?.puuid).toBe("100-BOTTOM");
		expect(report.group.map((p) => p.puuid)).toEqual([
			"100-MIDDLE",
			"100-TOP",
			"100-BOTTOM",
		]);
		// The enemy ADC who got stomped by our 15/1 carry is also a strong candidate.
		expect(report.ga!.lobbyRank).toBeLessThanOrEqual(2);
		expect(report.lobby.slice(0, 2).map((p) => p.puuid)).toContain(
			"200-BOTTOM",
		);

		const atm = report.titles.find((t) => t.name === "Máy ATM");
		expect(atm?.puuid).toBe("100-MIDDLE");
	});

	it("does not punish an even support for low CS", () => {
		const report = scoreMatch(
			makeMatch({ "100-TOP": { totalMinionsKilled: 150 } }),
			["100-UTILITY", "100-TOP"],
		);
		const support = report.group.find((p) => p.puuid === "100-UTILITY")!;
		// Equal to their lane opponent → perf ≈ 50
		expect(support.perf).toBeCloseTo(50, 0);
		expect(
			report.titles.find((t) => t.name === "Nông dân thất nghiệp")?.puuid,
		).toBe("100-TOP");
	});

	it("is harsher on losers than winners for the same line", () => {
		const report = scoreMatch(makeMatch(), []);
		const winTop = report.lobby.find((p) => p.puuid === "100-TOP")!;
		const loseTop = report.lobby.find((p) => p.puuid === "200-TOP")!;
		expect(loseTop.gaScore).toBeGreaterThan(winTop.gaScore);
	});

	it("handles a solo tracked player (no MVP, no titles)", () => {
		const report = scoreMatch(makeMatch(), ["200-JUNGLE"]);
		expect(report.ga?.puuid).toBe("200-JUNGLE");
		expect(report.mvp).toBeNull();
		expect(report.titles).toEqual([]);
		expect(report.ga!.lobbyRank).toBeGreaterThanOrEqual(1);
	});

	it("falls back to lobby average when no lane opponent exists", () => {
		const match = makeMatch({ "100-TOP": { teamPosition: "" } });
		const report = scoreMatch(match, ["100-TOP"]);
		expect(report.ga?.opponentPuuid).toBeNull();
		expect(Number.isFinite(report.ga!.gaScore)).toBe(true);
	});

	it("weighs contribution over raw deaths", () => {
		// Engage support dies a lot but is in every fight; the mid just hides.
		const match = makeMatch({
			"100-UTILITY": { kills: 2, deaths: 9, assists: 22 },
			"100-MIDDLE": {
				kills: 2,
				deaths: 3,
				assists: 1,
				totalDamageDealtToChampions: 9000,
			},
		});
		const report = scoreMatch(match, ["100-UTILITY", "100-MIDDLE"]);
		expect(report.ga?.puuid).toBe("100-MIDDLE");
	});

	it("credits the lowest-damage player for tanking", () => {
		const tank = { totalDamageTaken: 45000, damageSelfMitigated: 40000 };
		const lowDamage = { totalDamageDealtToChampions: 6000 };
		const base = makeMatch({ "100-TOP": lowDamage });
		const tanky = makeMatch({ "100-TOP": { ...lowDamage, ...tank } });
		const perf = (m: Match) =>
			scoreMatch(m, []).lobby.find((p) => p.puuid === "100-TOP")!.perf;
		expect(perf(tanky)).toBeGreaterThan(perf(base));
	});

	it("credits a tank jungler even when not the lowest damage dealer", () => {
		// Jungle (15k) isn't the lowest on team 100 (support has 8k).
		const tank = { totalDamageTaken: 45000, damageSelfMitigated: 40000 };
		const perf = (m: Match) =>
			scoreMatch(m, []).lobby.find((p) => p.puuid === "100-JUNGLE")!.perf;
		expect(perf(makeMatch({ "100-JUNGLE": tank }))).toBeGreaterThan(
			perf(makeMatch()),
		);
	});

	it("gives no tank credit to a carry who soaked less than they dealt", () => {
		const match = makeMatch({
			"100-TOP": { totalDamageTaken: 80000 },
			"100-MIDDLE": { totalDamageTaken: 10000 },
		});
		const perf = (m: Match) =>
			scoreMatch(m, []).lobby.find((p) => p.puuid === "100-MIDDLE")!.perf;
		expect(perf(match)).toBe(perf(makeMatch()));
	});

	it("credits an enchanter support for heals and shields", () => {
		// Soraka vs. a damage support: less damage, but heals the whole team.
		const enchanter = makeMatch({
			"100-UTILITY": {
				totalDamageDealtToChampions: 4000,
				totalHealsOnTeammates: 25000,
				totalDamageShieldedOnTeammates: 5000,
			},
		});
		const plainLowDamage = makeMatch({
			"100-UTILITY": { totalDamageDealtToChampions: 4000 },
		});
		const perf = (m: Match) =>
			scoreMatch(m, []).lobby.find((p) => p.puuid === "100-UTILITY")!.perf;
		expect(perf(enchanter)).toBeGreaterThan(perf(plainLowDamage));
		expect(perf(enchanter)).toBeGreaterThanOrEqual(50);
	});

	it("credits junglers for objectives", () => {
		const objectives = (jg: number, enemyJg: number) =>
			makeMatch({
				"100-JUNGLE": { damageDealtToObjectives: jg },
				"200-JUNGLE": { damageDealtToObjectives: enemyJg },
				// Laners chip turrets too, so shares aren't trivially 100%.
				"100-TOP": { damageDealtToObjectives: 20000 },
				"200-TOP": { damageDealtToObjectives: 20000 },
			});
		const perf = (m: Match) =>
			scoreMatch(m, []).lobby.find((p) => p.puuid === "100-JUNGLE")!.perf;
		expect(perf(objectives(40000, 10000))).toBeGreaterThan(
			perf(objectives(10000, 40000)),
		);
	});

	it("is fair across roles: even games give every role ≈ 50", () => {
		const report = scoreMatch(makeMatch(), []);
		for (const p of report.lobby) expect(p.perf).toBeCloseTo(50, 0);
	});

	it("awards titles vs. the lane opponent, not raw numbers", () => {
		// Top has far less vision than the support, but matches their own opponent;
		// the support is the one who fell behind theirs.
		const report = scoreMatch(
			makeMatch({ "100-UTILITY": { visionScore: 40 } }),
			["100-TOP", "100-UTILITY"],
		);
		expect(report.titles.find((t) => t.name === "Mù")?.puuid).toBe(
			"100-UTILITY",
		);
		// Nobody behind their opponent → no title at all.
		const even = scoreMatch(makeMatch(), ["100-TOP", "100-UTILITY"]);
		expect(even.titles.find((t) => t.name === "Mù")).toBeUndefined();
	});

	it("awards 'Ăn đâu ỉa đó' for >10 kills with deaths ≈ kills", () => {
		expect(isFeastAndFeed({ kills: 12, deaths: 11 })).toBe(true);
		expect(isFeastAndFeed({ kills: 12, deaths: 13 })).toBe(true);
		expect(isFeastAndFeed({ kills: 12, deaths: 12 })).toBe(true);
		expect(isFeastAndFeed({ kills: 12, deaths: 14 })).toBe(false);
		expect(isFeastAndFeed({ kills: 10, deaths: 10 })).toBe(false);

		const report = scoreMatch(
			makeMatch({ "100-BOTTOM": { kills: 13, deaths: 12 } }),
			["100-BOTTOM", "100-TOP"],
		);
		const title = report.titles.find((t) => t.name === "Ăn đâu ỉa đó");
		expect(title?.puuid).toBe("100-BOTTOM");
	});
});
