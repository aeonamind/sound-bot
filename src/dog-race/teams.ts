/**
 * Team colours, shared by every race style so a team looks the same in the
 * text track (ANSI), the results (emoji) and the GIF (hex). ANSI code blocks
 * on Discord only have eight foreground colours, so the palette follows them.
 */
export interface TeamStyle {
	marker: string;
	/** Foreground colour code for ```ansi blocks. */
	ansi: number;
	hex: string;
	/** Whether dark text reads better on this colour. */
	light: boolean;
}

export const TEAM_STYLES: TeamStyle[] = [
	{ marker: "🔴", ansi: 31, hex: "#e74c3c", light: false },
	{ marker: "🔵", ansi: 34, hex: "#3498db", light: false },
	{ marker: "🟢", ansi: 32, hex: "#2ecc71", light: false },
	{ marker: "🟡", ansi: 33, hex: "#f1c40f", light: true },
	{ marker: "🟣", ansi: 35, hex: "#9b59b6", light: false },
	{ marker: "🩵", ansi: 36, hex: "#1abc9c", light: false },
	{ marker: "⚪", ansi: 37, hex: "#ecf0f1", light: true },
	{ marker: "⚫", ansi: 30, hex: "#7f8c8d", light: false },
];

/**
 * The team a finishing place falls in, or null when there are no teams
 * (no team size, or everyone would be on one team).
 */
export function teamFor(
	place: number,
	teamSize: number,
	dogCount: number,
): TeamStyle | null {
	if (!teamSize || dogCount <= teamSize) return null;
	const team = Math.floor((place - 1) / teamSize);
	return TEAM_STYLES[team % TEAM_STYLES.length];
}
