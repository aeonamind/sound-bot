import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import type { Flags } from "youtube-dl-exec";
import youtubedlDefault, { create as createYoutubeDl } from "youtube-dl-exec";

type YtDlpFlags = Flags & {
	extractorArgs?: string;
	fragmentRetries?: number;
	httpChunkSize?: string;
};

const DEFAULT_COOKIE_PATHS = [
	"/secrets/youtube-cookies.txt",
	"/app/secrets/youtube-cookies.txt",
] as const;
const WRITABLE_COOKIES_PATH = "/tmp/youtube-cookies.txt";
const YT_DLP_CACHE_DIR = "/tmp/yt-dlp-cache";
const JS_RUNTIME_CANDIDATES = [
	// Deno is yt-dlp's recommended runtime; newer bun releases are unsupported.
	["deno", "/usr/local/bin/deno"],
	["bun", "/usr/local/bin/bun"],
] as const;

let resolvedCookiesFile: string | null | undefined;
let writableCookiesFile: string | null | undefined;
let youtubeDlInstance:
	| ReturnType<typeof createYoutubeDl>
	| typeof youtubedlDefault;

type JsRuntimeFlag = NonNullable<Flags["jsRuntimes"]>;

let resolvedJsRuntime: JsRuntimeFlag | undefined;

/** yt-dlp --js-runtimes value: YT_DLP_JS_RUNTIMES, else Deno, else bun. */
export function resolveJsRuntime(): JsRuntimeFlag {
	if (resolvedJsRuntime !== undefined) return resolvedJsRuntime;

	const override = process.env.YT_DLP_JS_RUNTIMES?.trim();
	if (override) {
		resolvedJsRuntime = override as JsRuntimeFlag;
		return resolvedJsRuntime;
	}

	const found = JS_RUNTIME_CANDIDATES.find(([, path]) => existsSync(path));
	resolvedJsRuntime = found ? `${found[0]}:${found[1]}` : "deno";
	return resolvedJsRuntime;
}

export function resolveYoutubeDl() {
	if (youtubeDlInstance) return youtubeDlInstance;

	const candidates = [process.env.YT_DLP_PATH, "/usr/local/bin/yt-dlp"].filter(
		(path): path is string => Boolean(path),
	);

	for (const path of candidates) {
		if (existsSync(path)) {
			youtubeDlInstance = createYoutubeDl(path);
			return youtubeDlInstance;
		}
	}

	youtubeDlInstance = youtubedlDefault;
	return youtubeDlInstance;
}

export function resolveCookiesFile(): string | null {
	if (resolvedCookiesFile !== undefined) return resolvedCookiesFile;

	const candidates = [
		process.env.YT_DLP_COOKIES_FILE,
		...DEFAULT_COOKIE_PATHS,
		`${process.cwd()}/youtube-cookies.txt`,
		`${process.cwd()}/secrets/youtube-cookies.txt`,
	].filter((path): path is string => Boolean(path));

	for (const path of [...new Set(candidates)]) {
		if (existsSync(path)) {
			resolvedCookiesFile = path;
			return path;
		}
	}

	resolvedCookiesFile = null;
	return null;
}

function resolveWritableCookiesFile(): string | null {
	if (writableCookiesFile !== undefined) return writableCookiesFile;

	const source = resolveCookiesFile();
	if (!source) {
		writableCookiesFile = null;
		return null;
	}

	try {
		copyFileSync(source, WRITABLE_COOKIES_PATH);
		writableCookiesFile = WRITABLE_COOKIES_PATH;
		return WRITABLE_COOKIES_PATH;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.warn(
			`yt-dlp: failed to copy cookies to writable path (${message}), using source file`,
		);
		writableCookiesFile = source;
		return source;
	}
}

/**
 * Player clients are left to yt-dlp's defaults on purpose: YouTube keeps
 * locking down individual clients (android_vr now needs a GVS PO token and
 * web_embedded is SABR-only → HTTP 403), and each yt-dlp release ships a
 * default set that still works. Override via YT_DLP_EXTRACTOR_ARGS if needed.
 */
export function buildExtractorArgs(): string | undefined {
	if (process.env.YT_DLP_EXTRACTOR_ARGS?.trim()) {
		return process.env.YT_DLP_EXTRACTOR_ARGS.trim();
	}

	const poToken = process.env.YT_DLP_PO_TOKEN?.trim();
	if (poToken) return `youtube:po_token=web+${poToken}`;

	return undefined;
}

export function getYtDlpStreamFlags(): YtDlpFlags {
	const flags: YtDlpFlags = {
		// HTTPS progressive audio only — never fall back to DASH/HLS (stutters when piped).
		// Opus audio first: WebM/Opus is passed to Discord without re-encoding.
		format:
			"ba[acodec=opus][protocol=https]/ba[protocol=https]/bestaudio[protocol=https]/best[format_id=18]/best[ext=mp4][protocol=https]",
		output: "-",
		noPart: true,
		quiet: true,
		noWarnings: true,
		retries: 10,
		fragmentRetries: 10,
		skipUnavailableFragments: true,
		httpChunkSize: "10M",
		remoteComponent: "ejs:github",
		jsRuntimes: resolveJsRuntime(),
		cacheDir: YT_DLP_CACHE_DIR,
	};

	const extractorArgs = buildExtractorArgs();
	if (extractorArgs) flags.extractorArgs = extractorArgs;

	const cookiesFile = resolveWritableCookiesFile();
	if (cookiesFile) flags.cookies = cookiesFile;

	return flags;
}

export function loadYoutubeCookieHeader(): string | null {
	const cookiesFile = resolveCookiesFile();
	if (!cookiesFile) return null;

	try {
		const cookies: string[] = [];

		for (const line of readFileSync(cookiesFile, "utf8").split("\n")) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;

			const parts = trimmed.split("\t");
			if (parts.length < 7) continue;

			const domain = parts[0] ?? "";
			if (!domain.includes("youtube.com") && !domain.includes("google.com")) {
				continue;
			}

			const name = parts[5];
			const value = parts[6];
			if (name && value) cookies.push(`${name}=${value}`);
		}

		return cookies.length > 0 ? cookies.join("; ") : null;
	} catch {
		return null;
	}
}

export function logYtDlpConfig(): void {
	mkdirSync(YT_DLP_CACHE_DIR, { recursive: true });

	const cookiesFile = resolveCookiesFile();
	const writableCookies = resolveWritableCookiesFile();
	const extractorArgs = buildExtractorArgs();

	console.log(`yt-dlp extractor args: ${extractorArgs ?? "(yt-dlp defaults)"}`);
	console.log(`yt-dlp js runtime: ${resolveJsRuntime()}`);

	if (cookiesFile) {
		console.log(`yt-dlp cookies: ${cookiesFile}`);
		if (writableCookies && writableCookies !== cookiesFile) {
			console.log(`yt-dlp cookies (writable): ${writableCookies}`);
		}
		return;
	}

	if (!process.env.YT_DLP_PATH) return;

	const expectedPath =
		process.env.YT_DLP_COOKIES_FILE ?? "/secrets/youtube-cookies.txt";

	console.warn(
		`yt-dlp: no cookies file found (expected at ${expectedPath}) — YouTube may block datacenter IPs; play-dl fallback will be used`,
	);
}
