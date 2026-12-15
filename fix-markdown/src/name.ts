// The better file name Claude suggests for a note. Nothing in here touches
// Obsidian, so it can be exercised on its own.

/** An HTML comment, so it stays invisible should it ever reach the rendered report. */
const MARKER = /^[ \t]*<!--[ \t]*filename:[ \t]*(.*?)[ \t]*-->[ \t]*$/gim;
const MAX_LENGTH = 120;

/** Told to Claude, which only suggests: the plugin renames, so links keep working. */
export const FILENAME_INSTRUCTION =
	"Do not rename or move the note yourself, whatever the skill says about renaming: Obsidian does it after the run, so that links to the note follow. If the skill's rules call for a better file name, end your final message with one extra line, `<!-- filename: The better name -->` (no folder, no .md). Leave that line out when the current name is fine. Give the name even if another note already has it: the plugin then adds a number, so there is no need to look into how it renames. The user does not see the line, and the report shows the rename, so do not describe it.";

/** A name that is safe as a file name and inside [[wikilinks]]; "" if nothing is left. */
export function cleanName(name: string): string {
	let clean = name
		.replace(/\.md$/i, "")
		.replace(/\s*:\s+/g, " - ")
		.replace(/[\\/:|]/g, "-")
		.replace(/[#^[\]*"<>`\p{Cc}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	if (clean.length > MAX_LENGTH) {
		const cut = clean.slice(0, MAX_LENGTH + 1);
		const space = cut.lastIndexOf(" ");
		clean = cut.slice(0, space > 0 ? space : MAX_LENGTH);
	}
	return clean.replace(/^[.\s]+|[.\s-]+$/g, "");
}

/** Take the suggested name, if any, out of Claude's report. */
export function splitReport(report: string): { report: string; name: string | null } {
	let name: string | null = null;
	const rest = report.replace(MARKER, (_line, suggested: string) => {
		name = cleanName(suggested) || null;
		return "";
	});
	return { report: rest.trim(), name };
}
