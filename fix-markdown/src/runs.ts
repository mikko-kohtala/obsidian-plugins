import type { ClaudeResult } from "./claude";
import type { NoteDiff } from "./diff";

export interface LogEntry {
	/** Milliseconds since the run started. */
	at: number;
	/** "tool" = something Claude did, "text" = something Claude said. */
	kind: "tool" | "text";
	text: string;
}

/** One press of the Fix button, from start to report. */
export interface FixRun {
	id: number;
	notePath: string;
	noteName: string;
	sourceUrl: string | null;
	dryRun: boolean;
	/** What the user told Claude to do in this run, if they wrote anything. */
	instructions?: string;
	/** True when the run carried on the Claude session of the note's run before it. */
	adjusts?: boolean;
	startedAt: number;
	status: "running" | "done" | "failed" | "cancelled";
	log: LogEntry[];
	result?: ClaudeResult;
	/** The note before and after the run, for the diff and Undo. */
	before?: string;
	after?: string;
	/** What changed in the note. Undefined until the run ends. */
	diff?: NoteDiff;
	undone?: boolean;
	/** Where the note was before the run renamed it. Unset when it kept its name. */
	renamedFrom?: string;
	/** What the user should know about the name: a clash, a failure, a dry run's suggestion. */
	nameNote?: string;
	/** Other vault files the run created, changed or deleted. */
	created: string[];
	modified: string[];
	deleted: string[];
	/** Files that changed while another fix was also running and that neither run named. */
	uncertain: string[];
	/** File paths and commands from this run's tool calls (see toolMention). */
	mentions: string;
	cancel: () => void;
}
