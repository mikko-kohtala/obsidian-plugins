// Note status: a dated property on the note ("fixed", "sent-to-kindle",
// "printed"), shown as an icon after the note's name in the file explorer.
//
// The property lives in the note, not in plugin data, so it follows the note
// through renames and moves and reaches every computer with the vault.
//
// This file is the same in fix-markdown, send-to-kindle and print-note, which
// each add their own icon to a shared box in the row. Keep the copies identical.
import { setIcon, TFile, type App, type Plugin } from "obsidian";

export interface StatusBadge {
	/** The property that holds the date. */
	property: string;
	icon: string;
	/** Tooltip for a note with this status. */
	label: (date: string) => string;
	/** Position among the badges of the other plugins, left to right. */
	order: number;
	/** A date for notes that have no property, from records older than it. */
	fallback?: (file: TFile) => string | null;
	/** True while the note is being worked on: its badge shows and blinks. */
	busy?: (file: TFile) => boolean;
	/** Tooltip while busy. */
	busyLabel?: string;
}

const BOX = "note-status-badges";
const BADGE = "note-status-badge";

/** The day as YYYY-MM-DD, in local time. */
export function isoDate(date: Date): string {
	const two = (n: number): string => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function today(): string {
	return isoDate(new Date());
}

/** Where the properties end: the index of the closing `---`, or -1 without properties. */
function closingLine(lines: string[]): number {
	if (lines[0]?.trim() !== "---") return -1;
	for (let i = 1; i < lines.length; i++) if (lines[i]?.trim() === "---") return i;
	return -1;
}

function propertyLine(lines: string[], end: number, property: string): number {
	for (let i = 1; i < end; i++) if (lines[i]?.startsWith(`${property}:`)) return i;
	return -1;
}

/** The value of a one-line property in a note's text. */
export function propertyIn(text: string, property: string): string | null {
	const lines = text.split(/\r?\n/);
	const at = propertyLine(lines, closingLine(lines), property);
	if (at < 0) return null;
	const value = lines[at]!.slice(property.length + 1).trim();
	return value.replace(/^(["'])(.*)\1$/, "$2") || null;
}

/**
 * The note's text with a one-line property set, or taken out when value is null.
 * Works on the text, so the rest of the properties keep their formatting.
 */
export function withProperty(text: string, property: string, value: string | null): string {
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = text.split(/\r?\n/);
	const end = closingLine(lines);
	if (end < 0) {
		if (value === null) return text;
		return ["---", `${property}: ${value}`, "---", text].join(newline);
	}
	const at = propertyLine(lines, end, property);
	if (value === null) {
		if (at < 0) return text;
		lines.splice(at, 1);
	} else if (at < 0) {
		lines.splice(end, 0, `${property}: ${value}`);
	} else {
		lines[at] = `${property}: ${value}`;
	}
	return lines.join(newline);
}

/** The date in a note's status property, or null when it has none. */
export function statusDate(app: App, file: TFile, property: string): string | null {
	const value: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.[property];
	if (typeof value === "string" && value.trim() !== "") return value.trim().slice(0, 10);
	if (value instanceof Date) return isoDate(value);
	return null;
}

/** Write the status into the note's properties. */
export async function setStatus(
	app: App,
	file: TFile,
	property: string,
	date: string | null,
): Promise<void> {
	await app.vault.process(file, (text) => withProperty(text, property, date));
}

/**
 * Show the badge after the name of every note that has the status, blinking
 * while the note is busy. Returns a function that redraws the badges, for when
 * a fallback record or the busy state changes.
 */
export function addExplorerBadge(plugin: Plugin, badge: StatusBadge): () => void {
	const { app } = plugin;
	const observers = new Map<HTMLElement, MutationObserver>();
	const mine = `.${BADGE}[data-status="${badge.property}"]`;
	let queued = false;

	const noteAt = (path: string | undefined): TFile | null => {
		const file = path ? app.vault.getAbstractFileByPath(path) : null;
		return file instanceof TFile && file.extension === "md" ? file : null;
	};

	// Changes the row only when it is wrong: every change here wakes the
	// observers again, the other plugins' too, and that has to settle.
	const decorate = (row: HTMLElement): void => {
		const file = noteAt(row.dataset["path"]);
		const busy = file ? (badge.busy?.(file) ?? false) : false;
		const date = file
			? (statusDate(app, file, badge.property) ?? badge.fallback?.(file) ?? null)
			: null;
		let box = row.querySelector<HTMLElement>(`:scope > .${BOX}`);
		let el = box?.querySelector<HTMLElement>(mine) ?? null;
		if (!date && !busy) {
			el?.remove();
			if (box && box.childElementCount === 0) box.remove();
			return;
		}
		box ??= row.createSpan({ cls: BOX });
		if (!el) {
			el = box.createSpan({ cls: BADGE, attr: { "data-status": badge.property } });
			el.style.order = String(badge.order);
			setIcon(el, badge.icon);
		}
		if (el.hasClass("is-busy") !== busy) el.toggleClass("is-busy", busy);
		const label = busy || !date ? (badge.busyLabel ?? "Working…") : badge.label(date);
		if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
	};

	const draw = (): void => {
		queued = false;
		for (const container of observers.keys()) {
			container.querySelectorAll<HTMLElement>(".nav-file-title").forEach(decorate);
		}
	};
	const refresh = (): void => {
		if (queued) return;
		queued = true;
		window.setTimeout(draw, 30);
	};

	// The explorer only keeps the rows in view in the page, and reuses them as
	// it scrolls, so watch it instead of decorating once.
	const attach = (): void => {
		for (const [container, observer] of observers) {
			if (container.isConnected) continue;
			observer.disconnect();
			observers.delete(container);
		}
		for (const leaf of app.workspace.getLeavesOfType("file-explorer")) {
			const container = leaf.view.containerEl;
			if (observers.has(container)) continue;
			const observer = new MutationObserver(refresh);
			observer.observe(container, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["data-path"],
			});
			observers.set(container, observer);
		}
		refresh();
	};

	app.workspace.onLayoutReady(attach);
	plugin.registerEvent(app.workspace.on("layout-change", attach));
	plugin.registerEvent(app.metadataCache.on("changed", refresh));
	plugin.register(() => {
		for (const observer of observers.values()) observer.disconnect();
		observers.clear();
		document.querySelectorAll(mine).forEach((el) => {
			const box = el.parentElement;
			el.remove();
			if (box?.childElementCount === 0) box.remove();
		});
	});
	return refresh;
}
