import { computeLaneDiff, type LaneDiff } from "./matchup";
import {
	analyzeDeaths,
	type DeathStats,
	dauTrauScore,
	describeDauTrau,
} from "./timeline";
import type { Match, Participant, TeamPosition, Timeline } from "./types";

/** Summoner's Rift queues we judge: draft, ranked solo/flex, blind, swiftplay, quickplay, clash. */
export const SCORABLE_QUEUES = new Set([400, 420, 430, 440, 480, 490, 700]);
const SUMMONERS_RIFT = 11;
const MIN_DURATION_SEC = 5 * 60;

export const QUEUE_NAMES: Record<number, string> = {
	400: "Thường (Cấm chọn)",
	420: "Xếp hạng Đơn/Đôi",
	430: "Thường (Chọn ẩn)",
	440: "Xếp hạng Linh hoạt",
	480: "Swiftplay",
	490: "Quickplay",
	700: "Clash",
};

type MetricKey =
	| "deaths"
	| "kda"
	| "impact"
	| "killParticipation"
	| "csPerMin"
	| "visionPerMin"
	| "deadRatio"
	| "objectives";

type Weights = Record<MetricKey, number>;

/**
 * Judged on contribution (fight impact, kill participation) far more than on
 * dying. Deaths already count inside KDA, so the separate death metrics stay
 * small: together the three weigh 0.3, not 0.35+, and a 2/9/20 engage support
 * isn't punished three times for the same deaths.
 */
export const DEFAULT_WEIGHTS: Weights = {
	deaths: 0.05,
	kda: 0.2,
	impact: 0.25,
	killParticipation: 0.25,
	csPerMin: 0.1,
	visionPerMin: 0.1,
	deadRatio: 0.05,
	objectives: 0,
};

/**
 * Supports aren't judged on CS; that weight goes to impact (damage, tanking,
 * heals/shields or crowd control), vision and kill participation. KDA weighs
 * less: an engage support is meant to go in first.
 */
export const SUPPORT_WEIGHTS: Weights = {
	deaths: 0.05,
	kda: 0.15,
	impact: 0.3,
	killParticipation: 0.3,
	csPerMin: 0,
	visionPerMin: 0.15,
	deadRatio: 0.05,
	objectives: 0,
};

/** Junglers are judged on dragons/barons/heralds too; jungle CS matters less. */
export const JUNGLE_WEIGHTS: Weights = {
	...DEFAULT_WEIGHTS,
	csPerMin: 0.05,
	impact: 0.2,
	objectives: 0.1,
};

export function weightsFor(position: TeamPosition): Weights {
	if (position === "UTILITY") return SUPPORT_WEIGHTS;
	if (position === "JUNGLE") return JUNGLE_WEIGHTS;
	return DEFAULT_WEIGHTS;
}

/**
 * Bump whenever the scoring formula changes: stored matches with an older
 * version are re-fetched and re-scored on startup so the leaderboard stays fair.
 * v1 = original weights, v2 = contribution-based weights + tank credit,
 * v3 = per-role fairness (frontline/enchanter credit, jungle objectives,
 * role-relative titles), v4 = crowd-control credit, lighter death penalty,
 * role inferred when Riot gives none.
 */
export const SCORING_VERSION = 4;

/** Fewer linked players than this in one match → no automatic report. */
export const MIN_GROUP_SIZE = 2;

/** "Ăn đâu ỉa đó": more than 10 kills, but died about as often (±1). */
export function isFeastAndFeed(p: { kills: number; deaths: number }): boolean {
	return p.kills > 10 && Math.abs(p.deaths - p.kills) <= 1;
}

export interface PlayerStats {
	puuid: string;
	name: string;
	championName: string;
	teamId: number;
	teamPosition: TeamPosition;
	win: boolean;
	kills: number;
	deaths: number;
	assists: number;
	kda: number;
	damageShare: number;
	/** Share of the team's damage taken + self-mitigated. */
	tankShare: number;
	/** Lowest champion damage on their team: judged on tankShare if that's better. */
	lowestTeamDamage: boolean;
	/** Share of the team's healing + shielding on teammates. */
	utilityShare: number;
	/** Share of the team's damage to objectives. */
	objectiveShare: number;
	/** Share of the team's crowd control on enemy champions. */
	ccShare: number;
	killParticipation: number;
	csPerMin: number;
	visionPerMin: number;
	deadSeconds: number;
	deadRatio: number;
	gold: number;
	cs: number;
	damage: number;
	visionScore: number;
	level: number;
}

export interface PlayerScore extends PlayerStats {
	/** 0–100, 50 = even with lane opponent. */
	perf: number;
	/** Each metric vs. the reference, 0–2 (1 = even, < 1 = worse). */
	rel: Record<MetricKey, number>;
	/** 0–100, higher = more "gà". */
	gaScore: number;
	/** 1 = gà nhất among all 10 players. */
	lobbyRank: number;
	opponentPuuid: string | null;
	/** Only present when the match timeline was available. */
	deathStats?: DeathStats;
	/** Versus the lane opponent; absent when there is none. */
	laneDiff?: LaneDiff;
}

export interface Title {
	emoji: string;
	name: string;
	puuid: string;
	detail: string;
}

export interface MatchReport {
	matchId: string;
	queueId: number;
	durationSec: number;
	endedAt: Date;
	/** All 10 players, most gà first. */
	lobby: PlayerScore[];
	/** Tracked players in this match, most gà first. */
	group: PlayerScore[];
	ga: PlayerScore | null;
	/** Only set when the group has ≥ 2 players. */
	mvp: PlayerScore | null;
	titles: Title[];
}

export function checkScorable(match: Match): { ok: boolean; reason?: string } {
	const { info } = match;
	if (info.mapId !== SUMMONERS_RIFT || !SCORABLE_QUEUES.has(info.queueId)) {
		return { ok: false, reason: `unsupported queue ${info.queueId}` };
	}
	if (info.gameDuration < MIN_DURATION_SEC) {
		return { ok: false, reason: "game too short" };
	}
	if (info.participants.some((p) => p.gameEndedInEarlySurrender)) {
		return { ok: false, reason: "remake" };
	}
	return { ok: true };
}

export function displayName(p: Participant): string {
	if (p.riotIdGameName) return p.riotIdGameName;
	return p.summonerName || p.championName;
}

export function computeStats(match: Match): PlayerStats[] {
	const { participants, gameDuration } = match.info;
	const minutes = Math.max(1, gameDuration / 60);

	const tanked = (p: Participant) =>
		(p.totalDamageTaken ?? 0) + (p.damageSelfMitigated ?? 0);

	const teamKills = new Map<number, number>();
	const teamDamage = new Map<number, number>();
	const teamTanked = new Map<number, number>();
	const teamMinDamage = new Map<number, number>();
	const teamUtility = new Map<number, number>();
	const teamObjectives = new Map<number, number>();
	const teamCc = new Map<number, number>();
	const utility = (p: Participant) =>
		(p.totalHealsOnTeammates ?? 0) + (p.totalDamageShieldedOnTeammates ?? 0);
	const add = (m: Map<number, number>, k: number, v: number) =>
		m.set(k, (m.get(k) ?? 0) + v);
	for (const p of participants) {
		add(teamKills, p.teamId, p.kills);
		add(teamDamage, p.teamId, p.totalDamageDealtToChampions);
		add(teamTanked, p.teamId, tanked(p));
		add(teamUtility, p.teamId, utility(p));
		add(teamObjectives, p.teamId, p.damageDealtToObjectives ?? 0);
		add(teamCc, p.teamId, p.timeCCingOthers ?? 0);
		teamMinDamage.set(
			p.teamId,
			Math.min(
				teamMinDamage.get(p.teamId) ?? Infinity,
				p.totalDamageDealtToChampions,
			),
		);
	}

	return participants.map((p) => {
		const kills = teamKills.get(p.teamId) ?? 0;
		const damage = teamDamage.get(p.teamId) ?? 0;
		const teamTank = teamTanked.get(p.teamId) ?? 0;
		const teamUtil = teamUtility.get(p.teamId) ?? 0;
		const teamObj = teamObjectives.get(p.teamId) ?? 0;
		const teamCcTotal = teamCc.get(p.teamId) ?? 0;
		const csPerMin = (p.totalMinionsKilled + p.neutralMinionsKilled) / minutes;
		return {
			puuid: p.puuid,
			name: displayName(p),
			championName: p.championName,
			teamId: p.teamId,
			teamPosition: p.teamPosition || inferPosition(p, csPerMin),
			win: p.win,
			kills: p.kills,
			deaths: p.deaths,
			assists: p.assists,
			kda: (p.kills + p.assists) / Math.max(1, p.deaths),
			damageShare: damage > 0 ? p.totalDamageDealtToChampions / damage : 0,
			tankShare: teamTank > 0 ? tanked(p) / teamTank : 0,
			lowestTeamDamage:
				p.totalDamageDealtToChampions === teamMinDamage.get(p.teamId),
			utilityShare: teamUtil > 0 ? utility(p) / teamUtil : 0,
			objectiveShare:
				teamObj > 0 ? (p.damageDealtToObjectives ?? 0) / teamObj : 0,
			ccShare: teamCcTotal > 0 ? (p.timeCCingOthers ?? 0) / teamCcTotal : 0,
			killParticipation: kills > 0 ? (p.kills + p.assists) / kills : 0,
			csPerMin,
			visionPerMin: p.visionScore / minutes,
			deadSeconds: p.totalTimeSpentDead,
			deadRatio: p.totalTimeSpentDead / Math.max(1, gameDuration),
			gold: p.goldEarned,
			cs: p.totalMinionsKilled + p.neutralMinionsKilled,
			damage: p.totalDamageDealtToChampions,
			visionScore: p.visionScore,
			level: p.champLevel ?? 0,
		};
	});
}

/**
 * Riot sometimes leaves teamPosition empty (e.g. odd lane swaps). Guess the
 * role from farm so a roaming support isn't judged on CS like a laner.
 */
function inferPosition(p: Participant, csPerMin: number): TeamPosition {
	const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
	if (cs > 0 && p.neutralMinionsKilled / cs > 0.5) return "JUNGLE";
	if (csPerMin < 3) return "UTILITY";
	return "";
}

const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));

/** Ratio of a over b, smoothed and clamped to [0, 2] (1 = equal). */
function ratio(a: number, b: number, eps: number): number {
	return clamp((a + eps) / (b + eps), 0, 2);
}

function average(stats: PlayerStats[]): PlayerStats {
	const avg = (k: keyof PlayerStats) =>
		stats.reduce((s, p) => s + (p[k] as number), 0) / stats.length;
	return {
		...stats[0],
		puuid: "",
		deaths: avg("deaths"),
		kda: avg("kda"),
		damageShare: avg("damageShare"),
		tankShare: avg("tankShare"),
		utilityShare: avg("utilityShare"),
		objectiveShare: avg("objectiveShare"),
		ccShare: avg("ccShare"),
		killParticipation: avg("killParticipation"),
		csPerMin: avg("csPerMin"),
		visionPerMin: avg("visionPerMin"),
		deadSeconds: avg("deadSeconds"),
		deadRatio: avg("deadRatio"),
	};
}

/** Soaked more of the team's damage than they dealt: a frontliner (tank, engage). */
export function isFrontline(p: {
	tankShare: number;
	damageShare: number;
	lowestTeamDamage?: boolean;
}): boolean {
	return Boolean(p.lowestTeamDamage) || p.tankShare > p.damageShare;
}

/** Gave more of the team's heals/shields than damage dealt: an enchanter. */
export function isEnchanter(p: {
	utilityShare: number;
	damageShare: number;
}): boolean {
	return p.utilityShare > p.damageShare;
}

/**
 * A support or frontliner who locked down more of the enemy than their share
 * of damage: a playmaker (hooks, engage, peel). Carries are left out so a
 * Teemo's blinds and slows don't stand in for damage they didn't deal.
 */
export function isPlaymaker(p: {
	teamPosition: TeamPosition;
	ccShare: number;
	damageShare: number;
	tankShare: number;
	lowestTeamDamage?: boolean;
}): boolean {
	return (
		(p.teamPosition === "UTILITY" || isFrontline(p)) &&
		p.ccShare > p.damageShare
	);
}

/**
 * Fight impact vs. the reference: damage dealt, or — whichever compares
 * better — damage soaked for frontliners, heals/shields for enchanters and
 * crowd control for playmakers, so a tank, a Soraka or a Blitzcrank isn't
 * judged like a carry.
 */
function impactRatio(me: PlayerStats, ref: PlayerStats): number {
	let best = ratio(me.damageShare, ref.damageShare, 0.02);
	if (isFrontline(me)) {
		best = Math.max(best, ratio(me.tankShare, ref.tankShare, 0.02));
	}
	if (isEnchanter(me)) {
		best = Math.max(best, ratio(me.utilityShare, ref.utilityShare, 0.02));
	}
	if (isPlaymaker(me)) {
		best = Math.max(best, ratio(me.ccShare, ref.ccShare, 0.02));
	}
	return best;
}

/** Each metric vs. a reference player, 0–2 (1 = even). */
export function relativeMetrics(
	me: PlayerStats,
	ref: PlayerStats,
): Record<MetricKey, number> {
	return {
		// "lower is better" metrics are inverted
		deaths: ratio(ref.deaths, me.deaths, 1),
		kda: ratio(me.kda, ref.kda, 0.5),
		impact: impactRatio(me, ref),
		killParticipation: ratio(me.killParticipation, ref.killParticipation, 0.05),
		csPerMin: ratio(me.csPerMin, ref.csPerMin, 0.5),
		visionPerMin: ratio(me.visionPerMin, ref.visionPerMin, 0.1),
		deadRatio: ratio(ref.deadRatio, me.deadRatio, 0.02),
		objectives: ratio(me.objectiveShare, ref.objectiveShare, 0.02),
	};
}

/** Performance vs. a reference player, 0–100 (50 = even). */
export function performance(me: PlayerStats, ref: PlayerStats): number {
	return weightedPerf(me, relativeMetrics(me, ref));
}

function weightedPerf(me: PlayerStats, r: Record<MetricKey, number>): number {
	const w = weightsFor(me.teamPosition);
	let sum = 0;
	for (const k of Object.keys(w) as MetricKey[]) sum += w[k] * r[k];
	return (sum / 2) * 100;
}

function findOpponent(me: PlayerStats, all: PlayerStats[]): PlayerStats | null {
	if (!me.teamPosition) return null;
	return (
		all.find(
			(p) => p.teamId !== me.teamId && p.teamPosition === me.teamPosition,
		) ?? null
	);
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function scoreMatch(
	match: Match,
	groupPuuids: Iterable<string>,
	timeline?: Timeline | null,
): MatchReport {
	const stats = computeStats(match);
	const lobbyAverage = average(stats);
	const deathStats = timeline
		? analyzeDeaths(
				timeline,
				new Map(match.info.participants.map((p) => [p.puuid, p.teamId])),
			)
		: null;

	const scored = stats.map((s) => {
		const opponent = findOpponent(s, stats);
		const rel = relativeMetrics(s, opponent ?? lobbyAverage);
		const perf = weightedPerf(s, rel);
		const ga = clamp((100 - perf) * (s.win ? 0.9 : 1.1), 0, 100);
		return {
			...s,
			perf: round1(perf),
			rel,
			gaScore: round1(ga),
			lobbyRank: 0,
			opponentPuuid: opponent?.puuid ?? null,
			deathStats: deathStats?.get(s.puuid),
			laneDiff: opponent ? computeLaneDiff(s, opponent, timeline) : undefined,
		};
	});

	const lobby = [...scored].sort((a, b) => b.gaScore - a.gaScore);
	lobby.forEach((p, i) => {
		p.lobbyRank = i + 1;
	});

	const groupSet = new Set(groupPuuids);
	const group = lobby.filter((p) => groupSet.has(p.puuid));

	const { info } = match;
	return {
		matchId: match.metadata.matchId,
		queueId: info.queueId,
		durationSec: info.gameDuration,
		endedAt: new Date(
			info.gameEndTimestamp ?? info.gameCreation + info.gameDuration * 1000,
		),
		lobby,
		group,
		ga: group[0] ?? null,
		mvp: group.length >= 2 ? group[group.length - 1] : null,
		titles: group.length >= 2 ? awardTitles(group) : [],
	};
}

function pick<T>(items: T[], score: (t: T) => number): T | null {
	let best: T | null = null;
	let bestScore = -Infinity;
	for (const it of items) {
		const s = score(it);
		if (s > bestScore) {
			best = it;
			bestScore = s;
		}
	}
	return best;
}

/**
 * The player who did worst on a metric compared to their own lane opponent,
 * so roles aren't compared raw (a top laner always has less vision than a
 * support). Nobody gets it unless they were actually behind (< 0.9).
 */
function worstVsOpponent(
	players: PlayerScore[],
	metric: MetricKey,
): PlayerScore | null {
	const p = pick(players, (x) => -x.rel[metric]);
	return p && p.rel[metric] < 0.9 ? p : null;
}

/** Side titles, awarded only within the tracked group. */
export function awardTitles(group: PlayerScore[]): Title[] {
	const titles: Title[] = [];
	const add = (
		p: PlayerScore | null,
		emoji: string,
		name: string,
		detail: string,
	) => {
		if (p) titles.push({ emoji, name, puuid: p.puuid, detail });
	};

	const atm = worstVsOpponent(group, "deaths");
	if (atm && atm.deaths > 0) {
		add(atm, "🏧", "Máy ATM", `${atm.deaths} lần nộp vàng cho địch`);
	}

	const spectator = worstVsOpponent(group, "killParticipation");
	add(
		spectator,
		"👀",
		"Khán giả",
		`tham gia ${Math.round((spectator?.killParticipation ?? 0) * 100)}% số mạng`,
	);

	const blind = worstVsOpponent(group, "visionPerMin");
	add(
		blind,
		"🦯",
		"Mù",
		`${blind?.visionPerMin.toFixed(2)} điểm tầm nhìn/phút`,
	);

	const farmers = group.filter((p) => p.teamPosition !== "UTILITY");
	const farmer = worstVsOpponent(farmers, "csPerMin");
	add(
		farmer,
		"🌾",
		"Nông dân thất nghiệp",
		`${farmer?.csPerMin.toFixed(1)} lính/phút`,
	);

	const sleeper = worstVsOpponent(group, "deadRatio");
	if (sleeper && sleeper.deadSeconds > 0) {
		const m = Math.floor(sleeper.deadSeconds / 60);
		const s = sleeper.deadSeconds % 60;
		add(sleeper, "🪦", "Nằm sàn lâu nhất", `${m}p${s}s xem màn hình xám`);
	}

	for (const p of group.filter(isFeastAndFeed)) {
		add(
			p,
			"🚽",
			"Ăn đâu ỉa đó",
			`${p.kills}/${p.deaths}/${p.assists}: ăn nhiều chết nhiều`,
		);
	}

	const bull = pick(group, (p) => dauTrauScore(p.deathStats));
	if (bull?.deathStats && dauTrauScore(bull.deathStats) >= 3) {
		add(bull, "🐂", "Đầu Trâu", describeDauTrau(bull.deathStats));
	}

	return titles;
}
