import {
	AttachmentBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
	EmbedBuilder,
	type Interaction,
	type InteractionEditReplyOptions,
	MessageFlags,
	SlashCommandBuilder,
} from "discord.js";
import { buildRaceView } from "../../dog-race/components";
import { type RaceGif, renderRaceGif } from "../../dog-race/gif";
import {
	mergeNames,
	parseNames,
	suggestNames,
	validateNames,
	voiceMemberNames,
} from "../../dog-race/names";
import { type Race, simulateRace } from "../../dog-race/race";
import { renderResults, renderTeams } from "../../dog-race/render";
import { createLogger } from "../../logger";
import type { Command } from "../types";

/** Discord throttles edits; ~1.5 edits/s keeps the text race smooth. */
const FRAME_INTERVAL_MS = 700;
/** Stay well under Discord's 10 MB upload limit for unboosted servers. */
const MAX_GIF_BYTES = 9 * 1024 * 1024;
/** Slack for the GIF to upload and start playing before results appear. */
const REVEAL_DELAY_MS = 1500;
const DEFAULT_TEAM_SIZE = 3;
const RESULTS_COLOR = 0xf1c40f;

type RaceStyle = "color" | "plain" | "gif";

const logger = createLogger("DogRace");

/** Never ping anyone, whatever the dogs are called. */
const NO_MENTIONS = { parse: [] };

/** Everyone (but bots) in the caller's voice channel, by display name. */
function getVoiceNames(interaction: Interaction): string[] {
	const channel = interaction.guild?.voiceStates.cache.get(
		interaction.user.id,
	)?.channel;
	if (!channel) return [];

	const humans = [...channel.members.values()].filter(
		(member) => !member.user.bot,
	);
	return voiceMemberNames(
		humans.map((member) => ({
			displayName: member.displayName,
			username: member.user.username,
		})),
	);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function edit(
	interaction: ChatInputCommandInteraction,
	options: Omit<InteractionEditReplyOptions, "allowedMentions">,
): Promise<boolean> {
	try {
		await interaction.editReply({ ...options, allowedMentions: NO_MENTIONS });
		return true;
	} catch (err) {
		logger.warn("Failed to update race message", err);
		return false;
	}
}

/** The animated race, or null to fall back to the text race. */
async function renderGif(
	race: Race,
	teamSize: number,
): Promise<RaceGif | null> {
	try {
		const startedAt = Date.now();
		const gif = await renderRaceGif(race, { teamSize });
		logger.debug(
			`Rendered ${gif.frames} frames (${Math.round(gif.buffer.length / 1024)} KB) in ${Date.now() - startedAt}ms`,
		);
		if (gif.buffer.length > MAX_GIF_BYTES) {
			logger.warn(`Race GIF too large (${gif.buffer.length} bytes)`);
			return null;
		}
		return gif;
	} catch (err) {
		logger.warn("Failed to render race GIF, falling back to text", err);
		return null;
	}
}

/**
 * The text race as a Components V2 message, played back in real time with
 * edits. Slow edits skip frames rather than slowing the race down.
 */
async function playTextRace(
	interaction: ChatInputCommandInteraction,
	race: Race,
	options: { colors: boolean; teamSize: number },
): Promise<void> {
	const view = (timeSec: number, frame: number) => ({
		components: [buildRaceView(race, timeSec, frame, options)],
		flags: MessageFlags.IsComponentsV2 as const,
		allowedMentions: NO_MENTIONS,
	});

	try {
		if (interaction.deferred || interaction.replied) {
			await interaction.editReply(view(0, 0));
		} else {
			await interaction.reply(view(0, 0));
		}
	} catch (err) {
		logger.warn("Failed to post the race", err);
		return;
	}

	const startedAt = Date.now();
	for (let frame = 1; ; frame++) {
		const frameStartedAt = Date.now();
		const wait =
			FRAME_INTERVAL_MS - ((frameStartedAt - startedAt) % FRAME_INTERVAL_MS);
		await sleep(wait);

		const elapsedSec = (Date.now() - startedAt) / 1000;
		const timeSec = Math.min(elapsedSec, race.duration);
		if (!(await edit(interaction, view(timeSec, frame)))) return;
		if (timeSec >= race.duration) return;
	}
}

/** Post the GIF, then reveal results once it has played. */
async function playGifRace(
	interaction: ChatInputCommandInteraction,
	race: Race,
	teamSize: number,
): Promise<void> {
	await interaction.deferReply();

	const gif = await renderGif(race, teamSize);
	if (!gif) {
		await playTextRace(interaction, race, { colors: true, teamSize });
		return;
	}

	const teams = renderTeams(race, teamSize);
	const title = `🏁 **DOG RACE** · ${race.names.length} dogs${
		teams.length > 0 ? ` · teams of ${teamSize}` : ""
	}`;
	const posted = await edit(interaction, {
		content: `${title}\n⏳ Results once the dogs are home…`,
		files: [new AttachmentBuilder(gif.buffer, { name: "dog-race.gif" })],
	});
	if (!posted) return;

	// Hold the results back until the GIF has played, so they don't spoil
	// the finish. Omitting `files` keeps the GIF attached.
	await sleep(gif.playMs + REVEAL_DELAY_MS);
	const results = new EmbedBuilder()
		.setColor(RESULTS_COLOR)
		.setDescription(renderResults(race))
		.addFields(teams);
	await edit(interaction, { content: title, embeds: [results] });
}

const command: Command = {
	data: new SlashCommandBuilder()
		.setName("dog-race")
		.setDescription(
			"Race dogs and split teams by finishing order! Leave empty to race your voice channel.",
		)
		.addStringOption((option) =>
			option
				.setName("dogs")
				.setDescription(
					"Names separated by commas. Empty = everyone in your voice channel",
				)
				.setMaxLength(600)
				.setAutocomplete(true),
		)
		.addStringOption((option) =>
			option
				.setName("extra")
				.setDescription("More names to add, separated by commas")
				.setMaxLength(400),
		)
		.addIntegerOption((option) =>
			option
				.setName("team-size")
				.setDescription(
					`Split the finishing order into teams of this size (default ${DEFAULT_TEAM_SIZE})`,
				)
				.setMinValue(1)
				.setMaxValue(8),
		)
		.addStringOption((option) =>
			option
				.setName("style")
				.setDescription("How to show the race (default: coloured text)")
				.addChoices(
					{ name: "Coloured text (default)", value: "color" },
					{ name: "Plain text (if colours look broken)", value: "plain" },
					{ name: "Animated GIF", value: "gif" },
				),
		),

	cooldown: 15,

	async autocomplete(interaction: AutocompleteInteraction) {
		const focused = interaction.options.getFocused(true);
		if (focused.name !== "dogs") return interaction.respond([]);
		return interaction.respond(
			suggestNames(focused.value, getVoiceNames(interaction)),
		);
	},

	async execute(interaction: ChatInputCommandInteraction) {
		const typed = parseNames(interaction.options.getString("dogs"));
		const extra = parseNames(interaction.options.getString("extra"));
		const teamSize =
			interaction.options.getInteger("team-size") ?? DEFAULT_TEAM_SIZE;
		const style = (interaction.options.getString("style") ??
			"color") as RaceStyle;

		// An empty `dogs` means "everyone in my voice channel".
		const base = typed.length > 0 ? typed : getVoiceNames(interaction);
		// Repeats (e.g. an `extra` who is also in voice) are dropped quietly.
		const names = mergeNames(base, extra);

		const error = validateNames(names);
		if (error) {
			return interaction.reply({
				content: error,
				flags: MessageFlags.Ephemeral,
			});
		}

		const race = simulateRace(names);
		if (style === "gif") return playGifRace(interaction, race, teamSize);
		return playTextRace(interaction, race, {
			colors: style === "color",
			teamSize,
		});
	},
};

export default command;
