import {
	FileSystemAdapter,
	MarkdownView,
	normalizePath,
	Notice,
	Plugin,
	setIcon,
	TAbstractFile,
	TFile,
} from "obsidian";
import { runClaude } from "./claude";
import { diffNote } from "./diff";
import { confirm, formatDuration } from "./modals";
import { FILENAME_INSTRUCTION, splitReport } from "./name";
import { addExplorerBadge, statusDate, today, withProperty } from "./noteStatus";
import type { FixRun } from "./runs";
import {
	DEFAULT_SETTINGS,
	FixMarkdownSettingTab,
	folderList,
	type FixMarkdownSettings,
} from "./settings";
import { REPORT_VIEW, ReportView } from "./view";

const ICON = "wand-2";
const LABEL = "Fix Markdown with Claude";
/** The property a fixed note gets, with the date. */
export const FIXED = "fixed";
/** Runs kept for the report panel's picker. */
const KEEP_RUNS = 20;
/** Cap on what is kept of a run's tool calls for tracing file changes. */
const MAX_MENTIONS = 200_000;

/** True when the run's tool calls named this vault path (or its file name). */
function mentions(run: FixRun, path: string): boolean {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return run.mentions.includes(path) || (name !== "" && run.mentions.includes(name));
}

/** The address a note was clipped from, as Web Clipper records it. */
export function sourceUrl(frontmatter: Record<string, unknown> | undefined): string | null {
	for (const key of ["source", "url"]) {
		const value = frontmatter?.[key];
		if (typeof value !== "string") continue;
		try {
			const url = new URL(value.trim());
			if (url.protocol === "http:" || url.protocol === "https:") return url.href;
		} catch {
			// not a URL
		}
	}
	return null;
}

/** Quoted: note names have spaces, and may have quotes of their own. */
function quotePath(notePath: string): string {
	return `"${notePath.replace(/(["\\])/g, "\\$1")}"`;
}

export function buildPrompt(
	skill: string,
	notePath: string,
	url: string | null,
	instructions?: string,
): string {
	const command = `/${skill} ${quotePath(notePath)}${url ? ` ${url}` : ""}`;
	if (!instructions) return command;
	return `${command}\n\nThe user added these instructions for this fix. Follow them, also where they differ from the skill's rules:\n\n${instructions}`;
}

/** What `fix` can be told beyond which note to fix. */
export interface FixOptions {
	/** What the user wants done, in their own words. */
	instructions?: string;
	/** A finished run of the same note: with instructions, its Claude session is carried on. */
	after?: FixRun;
	/** Called once the run is in the list, so not when the fix was called off. */
	onStart?: () => void;
}

export interface AdjustContext {
	notePath: string;
	instructions: string;
	/** This round may change nothing. */
	dryRun: boolean;
	/** The run being carried on was a dry run. */
	wasDryRun: boolean;
	/** The user undid that run's changes to the note. */
	undone: boolean;
	confirmedProtected: boolean;
}

/**
 * The message that carries on a finished run's session. The session keeps the
 * system prompt of its first run (see ClaudeOptions.systemPrompt), so whatever
 * is different this time has to be said here.
 */
export function buildAdjustPrompt(context: AdjustContext): string {
	const lines = [
		`The user read your report and now asks for what is below. The note is at ${quotePath(context.notePath)}.`,
		context.undone
			? "They undid your changes to the note first, so it is back as it was before you started. The files you made are still there."
			: "It may have been renamed, marked as fixed or edited since your last turn.",
		"Read the note again before you change it. Follow the user's request, also where it differs from the skill's rules, and keep to the skill for everything else.",
	];
	if (context.dryRun) {
		lines.push("This round is a dry run: change nothing, and report what you would change.");
	} else if (context.wasDryRun) {
		lines.push("This round is not a dry run any more: make the changes.");
	}
	if (context.confirmedProtected) {
		lines.push(
			"The user was asked and confirmed that this note may be changed even though it is in a folder of already-ingested sources.",
		);
	}
	lines.push(
		"The same rules as before apply: nobody can answer a question, and your final message is the report, in the same sections, about this round only.",
		"",
		"The user's request:",
		"",
		context.instructions,
	);
	return lines.join("\n");
}

export function buildSystemPrompt(dryRun: boolean, confirmedProtected: boolean): string {
	const lines = [
		"This run was started by a button in Obsidian and is unattended: nobody can answer a question or approve a prompt.",
		"Never ask. When the skill says to ask the user, take the safe option instead and say in the report what you left undone and why.",
		"If an action is refused, carry on with the rest and list it in the report.",
		"While you work, say in a sentence what you found or are about to do before each step: the user watches these lines live.",
		"Obsidian keeps its own copy of the note from before the run and shows the user a diff, so you do not need to make a backup.",
		"Your final message is shown to the user as the report. Write it in Markdown with these sections, skipping any that would be empty: **What was wrong**, **What I changed**, **New files**, **Left as is** (with why). Be specific, name the place in the note, keep it short, and add nothing after it.",
		FILENAME_INSTRUCTION,
	];
	if (confirmedProtected) {
		lines.push(
			"The user was asked and confirmed that this note may be fixed even though it is in a folder of already-ingested sources.",
		);
	}
	if (dryRun) {
		lines.push(
			"This is a dry run: change nothing. Report what is wrong with the note and what you would change.",
		);
	}
	return lines.join("\n");
}

export default class FixMarkdownPlugin extends Plugin {
	settings: FixMarkdownSettings = DEFAULT_SETTINGS;
	/** Newest first. */
	runs: FixRun[] = [];

	private nextId = 1;
	private ribbonIcon: HTMLElement | null = null;
	private statusBarEl: HTMLElement | null = null;
	private readonly headerButtons = new Map<MarkdownView, HTMLElement>();
	private refreshBadges: () => void = () => {};

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(REPORT_VIEW, (leaf) => new ReportView(leaf, this));

		this.addCommand({
			id: "fix",
			name: "Fix current note with Claude",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
				if (!file) return false;
				if (!checking) void this.fix(file);
				return true;
			},
		});
		this.addCommand({
			id: "instruct",
			name: "Fix current note with instructions",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
				if (!file) return false;
				if (!checking) void this.showInstructions(file);
				return true;
			},
		});
		this.addCommand({
			id: "cancel",
			name: "Cancel fixing the current note",
			checkCallback: (checking) => {
				const path = this.app.workspace.getActiveFile()?.path;
				const run = path ? this.runningRun(path) : undefined;
				if (!run) return false;
				if (!checking) run.cancel();
				return true;
			},
		});
		this.addCommand({
			id: "cancel-all",
			name: "Cancel all running fixes",
			checkCallback: (checking) => {
				const running = this.runs.filter((run) => run.status === "running");
				if (running.length === 0) return false;
				if (!checking) for (const run of running) run.cancel();
				return true;
			},
		});
		this.addCommand({
			id: "show-report",
			name: "Show the fix report",
			callback: () => void this.showReport(null),
		});

		// Right-click a note in the file explorer, or the "more options" menu of a tab.
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || file.extension !== "md") return;
				menu.addItem((item) =>
					item
						.setTitle(LABEL)
						.setIcon(ICON)
						.onClick(() => void this.fix(file)),
				);
			}),
		);

		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncHeaderButtons()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.syncHeaderButtons()));
		// A tab can switch notes without a layout change: keep its button's state right.
		this.registerEvent(this.app.workspace.on("file-open", () => this.syncHeaderButtons()));
		this.app.workspace.onLayoutReady(() => this.syncHeaderButtons());
		this.registerEvent(this.app.metadataCache.on("changed", () => this.syncHeaderButtons()));
		this.syncRibbonIcon();

		// A wand after the name of every fixed note in the file explorer.
		this.refreshBadges = addExplorerBadge(this, {
			property: FIXED,
			icon: ICON,
			label: (date) => `Fixed with Claude on ${date}`,
			order: 1,
			busy: (file) => this.runningRun(file.path) !== undefined,
			busyLabel: "Claude is fixing this note",
		});

		// Runs are matched to notes by path, so follow a note when it is renamed.
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!(file instanceof TFile)) return;
				const renamed = this.runs.filter((run) => run.notePath === oldPath);
				for (const run of renamed) {
					run.notePath = file.path;
					run.noteName = file.basename;
				}
				for (const view of this.reportViews()) view.noteRenamed(oldPath, file.path);
				for (const run of renamed) this.notifyViews(run, "state");
			}),
		);

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("mod-clickable", "fix-markdown-statusbar");
		this.statusBarEl.addEventListener("click", () => {
			const running = this.runs.filter((run) => run.status === "running");
			void this.showReport(running.length === 1 ? running[0]!.id : null);
		});
		this.syncStatusBar();

		this.addSettingTab(new FixMarkdownSettingTab(this.app, this));
	}

	onunload(): void {
		for (const run of this.runs) if (run.status === "running") run.cancel();
		for (const button of this.headerButtons.values()) button.remove();
		this.headerButtons.clear();
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<FixMarkdownSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	syncRibbonIcon(): void {
		if (this.settings.showRibbonIcon && !this.ribbonIcon) {
			this.ribbonIcon = this.addRibbonIcon(ICON, LABEL, () => {
				const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
				if (!file) {
					new Notice("Open a note to fix it.");
					return;
				}
				void this.fix(file);
			});
		} else if (!this.settings.showRibbonIcon && this.ribbonIcon) {
			this.ribbonIcon.remove();
			this.ribbonIcon = null;
		}
	}

	/** The newest run of this note, if it was fixed in this session. */
	latestRun(path: string): FixRun | undefined {
		return this.runs.find((run) => run.notePath === path);
	}

	runningRun(path: string): FixRun | undefined {
		return this.runs.find((run) => run.notePath === path && run.status === "running");
	}

	/** The source URL in a note's properties. */
	noteSourceUrl(file: TFile): string | null {
		return sourceUrl(this.app.metadataCache.getFileCache(file)?.frontmatter);
	}

	/** "Fixing 2 notes" in the status bar while any fix runs. */
	private syncStatusBar(): void {
		const el = this.statusBarEl;
		if (!el) return;
		const count = this.runs.filter((run) => run.status === "running").length;
		el.toggle(count > 0);
		if (count === 0) return;
		el.empty();
		setIcon(el.createSpan({ cls: "fix-markdown-statusbar-icon" }), ICON);
		el.createSpan({ text: count === 1 ? "Fixing 1 note" : `Fixing ${count} notes` });
		el.setAttribute("aria-label", "Show the fix report");
		el.setAttribute("data-tooltip-position", "top");
	}

	/** Keep one Fix Markdown button in the header of every open note, lit while it is being fixed. */
	syncHeaderButtons(): void {
		const open = new Set<MarkdownView>();
		if (this.settings.showHeaderButton) {
			for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
				const view = leaf.view;
				if (!(view instanceof MarkdownView)) continue; // tab not loaded yet
				open.add(view);
				if (this.headerButtons.has(view)) continue;
				const button = view.addAction(ICON, LABEL, () => {
					if (view.file) void this.fix(view.file);
				});
				this.headerButtons.set(view, button);
			}
		}
		for (const [view, button] of this.headerButtons) {
			if (open.has(view)) continue;
			button.remove();
			this.headerButtons.delete(view);
		}
		for (const [view, button] of this.headerButtons) {
			const busy = view.file ? this.runningRun(view.file.path) !== undefined : false;
			const fixed = view.file ? statusDate(this.app, view.file, FIXED) : null;
			button.toggleClass("fix-markdown-busy", busy);
			button.toggleClass("fix-markdown-done", !busy && fixed !== null);
			button.setAttribute(
				"aria-label",
				busy
					? "Claude is fixing this note: show progress"
					: fixed
						? `Fixed with Claude on ${fixed}: fix again`
						: LABEL,
			);
		}
	}

	/** Open the report panel in the right sidebar, on this run (or the latest). */
	async showReport(runId: number | null): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(REPORT_VIEW)[0];
		if (!leaf) {
			leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf("split");
			await leaf.setViewState({ type: REPORT_VIEW, active: true });
		}
		await workspace.revealLeaf(leaf);
		if (leaf.view instanceof ReportView) leaf.view.show(runId);
	}

	/** Open the report panel on this note, with the cursor in its instruction box. */
	private async showInstructions(file: TFile): Promise<void> {
		const run = this.latestRun(file.path);
		await this.showReport(run?.id ?? null);
		if (run?.status === "running") {
			new Notice(
				`Claude is still fixing "${file.basename}": tell it what to adjust when it is done.`,
			);
			return;
		}
		for (const view of this.reportViews()) if (view.focusPrompt(file.path)) return;
	}

	private reportViews(): ReportView[] {
		return this.app.workspace
			.getLeavesOfType(REPORT_VIEW)
			.map((leaf) => leaf.view)
			.filter((view): view is ReportView => view instanceof ReportView);
	}

	private notifyViews(run: FixRun, change: "log" | "state"): void {
		for (const view of this.reportViews()) view.update(run, change);
		if (change === "state") {
			this.syncHeaderButtons();
			this.syncStatusBar();
			this.refreshBadges();
		}
	}

	/** True when the note sits in a folder whose notes should not change without asking. */
	private isProtected(path: string): boolean {
		const inAny = (folders: string[]): boolean => folders.some((f) => path.startsWith(f));
		return (
			inAny(folderList(this.settings.confirmFolders)) &&
			!inAny(folderList(this.settings.confirmExceptions))
		);
	}

	/** Write out unsaved edits, so Claude reads what is on screen. */
	private async saveOpenEdits(file: TFile): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === file.path) await view.save();
		}
	}

	async fix(file: TFile, options: FixOptions = {}): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) {
			new Notice("Fix Markdown needs a vault stored on this computer.");
			return;
		}
		const already = this.runningRun(file.path);
		if (already) {
			void this.showReport(already.id);
			new Notice(`Claude is already fixing "${file.basename}".`);
			return;
		}

		const dryRun = this.settings.permissionMode === "plan";
		let confirmedProtected = false;
		if (!dryRun && this.isProtected(file.path)) {
			confirmedProtected = await confirm(
				this.app,
				"Fix this note?",
				`"${file.basename}" is in ${file.parent?.path ?? "a protected folder"}, where notes are treated as finished. Let Claude change it anyway?`,
				"Fix it",
			);
			if (!confirmedProtected) return;
		}

		await this.saveOpenEdits(file);
		const url = this.noteSourceUrl(file);
		const startName = file.basename;

		// With instructions and a finished run of this note to go on from, Claude
		// carries on that run's session: it knows what it found and did.
		const instructions = options.instructions?.trim() || undefined;
		const previous = options.after?.notePath === file.path ? options.after : undefined;
		const resume = instructions ? previous?.result?.sessionId : undefined;
		const prompt =
			instructions && previous && resume
				? buildAdjustPrompt({
						notePath: file.path,
						instructions,
						dryRun,
						wasDryRun: previous.dryRun,
						undone: previous.undone === true,
						confirmedProtected,
					})
				: buildPrompt(this.settings.skill, file.path, url, instructions);

		const run: FixRun = {
			id: this.nextId++,
			notePath: file.path,
			noteName: file.basename,
			sourceUrl: url,
			dryRun,
			instructions,
			adjusts: resume !== undefined,
			startedAt: Date.now(),
			status: "running",
			log: [],
			before: await adapter.read(file.path),
			created: [],
			modified: [],
			deleted: [],
			uncertain: [],
			mentions: "",
			cancel: () => {},
		};
		this.runs.unshift(run);
		this.runs.splice(KEEP_RUNS);
		options.onStart?.();

		// Other files the run touches (attachments, mostly). Claude writes to disk;
		// Obsidian's file watcher turns that into these events. With several fixes
		// running, a change can't be told apart by timing alone: `overlapped` keeps
		// the ones made while another fix was running, sorted out when the run ends.
		const others = {
			created: new Set<string>(),
			modified: new Set<string>(),
			deleted: new Set<string>(),
			/** Path → the other fixes that were running when it changed. */
			overlapped: new Map<string, Set<FixRun>>(),
		};
		const track =
			(kind: "created" | "modified" | "deleted") =>
			(changed: TAbstractFile): void => {
				if (!(changed instanceof TFile)) return;
				const running = this.runs.filter((each) => each.status === "running");
				// A note being fixed belongs to its own run, which diffs it.
				if (running.some((each) => each.notePath === changed.path)) return;
				if (kind === "modified" && others.created.has(changed.path)) return;
				others[kind].add(changed.path);
				for (const other of running) {
					if (other === run) continue;
					const seen = others.overlapped.get(changed.path) ?? new Set<FixRun>();
					seen.add(other);
					others.overlapped.set(changed.path, seen);
				}
			};
		const refs = [
			this.app.vault.on("create", track("created")),
			this.app.vault.on("modify", track("modified")),
			this.app.vault.on("delete", track("deleted")),
		];

		const handle = runClaude(
			{
				claudePath: this.settings.claudePath,
				extraPath: this.settings.extraPath,
				cwd: adapter.getBasePath(),
				prompt,
				systemPrompt: buildSystemPrompt(dryRun, confirmedProtected),
				resume,
				permissionMode: this.settings.permissionMode,
				model: this.settings.model,
				effort: this.settings.effort,
				timeoutMs: this.settings.timeoutMinutes * 60_000,
			},
			(kind, text, mention) => {
				run.log.push({ at: Date.now() - run.startedAt, kind, text });
				if (mention && run.mentions.length < MAX_MENTIONS) run.mentions += `\n${mention}`;
				this.notifyViews(run, "log");
			},
		);
		run.cancel = handle.cancel;
		this.notifyViews(run, "state");

		const mode = this.settings.showReport;
		let progress: Notice | null = null;
		if (mode === "start") {
			await this.showReport(run.id);
		} else {
			progress = new Notice(
				`${dryRun ? "Checking" : resume ? "Adjusting" : "Fixing"} "${file.basename}" with Claude… Click to watch.`,
				0,
			);
			this.onNoticeClick(progress, () => void this.showReport(run.id));
		}

		const result = await handle.done;
		for (const ref of refs) this.app.vault.offref(ref);
		progress?.hide();

		run.result = result;
		// A session that could not be carried on at all (it is gone) won't work next
		// time either: without its id, the next instructions start a new fix.
		if (resume && !result.ok && result.turns === 0) result.sessionId = undefined;
		// Claude's last message is the report, which has its own section.
		const last = run.log[run.log.length - 1];
		if (last?.kind === "text" && last.text.trim() === result.report.trim()) run.log.pop();
		const { report, name } = splitReport(result.report);
		result.report = report;
		run.after = await adapter.read(file.path).catch(() => "");
		run.diff = diffNote(run.before ?? "", run.after);
		// Mark the note as fixed, after the diff so the mark is not shown as a
		// change, and before `after` is kept so Undo does not see it as a later edit.
		if (result.ok && !dryRun && run.after !== "") {
			const marked = withProperty(run.after, FIXED, today());
			if (marked !== run.after) {
				await adapter.write(file.path, marked);
				run.after = marked;
			}
		}
		// A file changed while another fix ran is that fix's if only it named the
		// file; if neither did, it stays here, marked as uncertain.
		const theirs = (path: string): boolean =>
			!mentions(run, path) &&
			[...(others.overlapped.get(path) ?? [])].some((other) => mentions(other, path));
		const ours = (path: string): boolean => !theirs(path);
		run.created = [...others.created].filter(ours).sort();
		run.modified = [...others.modified]
			.filter((path) => !others.deleted.has(path))
			.filter(ours)
			.sort();
		run.deleted = [...others.deleted]
			.filter((path) => !others.created.has(path))
			.filter(ours)
			.sort();
		run.uncertain = [...run.created, ...run.modified, ...run.deleted].filter(
			(path) => others.overlapped.has(path) && !mentions(run, path),
		);
		// If the user renamed the note meanwhile, keep their name.
		if (name && result.ok && file.basename === startName) await this.applyName(run, file, name);
		run.status = result.cancelled ? "cancelled" : result.ok ? "done" : "failed";
		this.notifyViews(run, "state");

		// Don't pull the panel away from another report being read: the notice links here.
		const readingOther = this.reportViews().some((view) => view.showsOtherRun(run.id));
		if (mode === "finish" && !readingOther) await this.showReport(run.id);

		const changed = run.diff.added + run.diff.removed;
		const what = result.cancelled
			? "Cancelled"
			: !result.ok
				? "Fix failed for"
				: dryRun
					? "Checked"
					: changed > 0
						? `Fixed (${changed} lines changed)`
						: run.renamedFrom
							? "Renamed to"
							: "No changes needed in";
		const done = new Notice(
			`${what} "${file.basename}" · ${formatDuration(result.durationMs)}${mode === "start" ? "" : ". Click for the report."}${run.nameNote ? `\n\n${run.nameNote}` : ""}`,
			mode === "start" && !run.nameNote ? 5000 : 0,
		);
		this.onNoticeClick(done, () => void this.showReport(run.id));
	}

	/** Whether another file in the note's folder has this name. macOS ignores case. */
	private isTaken(file: TFile, name: string): boolean {
		const fileName = `${name}.${file.extension}`.toLowerCase();
		return (file.parent?.children ?? []).some(
			(other) => other !== file && other.name.toLowerCase() === fileName,
		);
	}

	/** Rename the note in its folder. False when another file already has that name. */
	async rename(file: TFile, name: string): Promise<boolean> {
		if (this.isTaken(file, name)) return false;
		// Unlike a rename on disk, this updates the links to the note.
		await this.app.fileManager.renameFile(
			file,
			normalizePath(`${file.parent?.path ?? ""}/${name}.${file.extension}`),
		);
		return true;
	}

	/** Give the note the name Claude suggested, numbered if another note has it. */
	private async applyName(run: FixRun, file: TFile, suggested: string): Promise<void> {
		let name = suggested;
		for (let n = 2; this.isTaken(file, name); n++) name = `${suggested} ${n}`;
		if (name !== suggested) {
			run.nameNote = `The folder already has a note named "${suggested}": check whether they are the same article.`;
		}
		if (name === file.basename) return;
		if (run.dryRun) {
			run.nameNote = [`A better file name would be "${name}".`, run.nameNote]
				.filter(Boolean)
				.join(" ");
			return;
		}
		const from = file.path;
		try {
			await this.rename(file, name);
			run.renamedFrom = from;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			run.nameNote = `Could not rename to "${name}": ${reason}`;
		}
	}

	private onNoticeClick(notice: Notice, action: () => void): void {
		// noticeEl is the whole notice in older Obsidian and only its text in newer
		// versions: listen on the notice box either way, so its padding counts too.
		const box = notice.noticeEl.closest(".notice") ?? notice.noticeEl;
		box.addEventListener("click", action);
	}
}
