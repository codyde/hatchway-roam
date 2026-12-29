// The pretend file system New sandbox's connector answers: it knows folders only (making them, naming them, listing
// them) so a session can start there; everything else is refused in plain words, and nothing reaches the hub.

import { type Context, lastName, pathOf, pathParts, resolvedPath } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, FileError, type Result } from "@earendil-works/pi-roam/v1/server";

/** What a refused file or command says: plain, short, and true until the session has a sandbox. */
export const PRETEND_REFUSED = "New sandbox only has folders until a session starts. It has no files or commands yet.";

type Env = ExecutionEnv;
type OkOf<F extends (...args: never[]) => Promise<{ ok: boolean }>> = Extract<Awaited<ReturnType<F>>, { ok: true }>;
type ErrOf<F extends (...args: never[]) => Promise<{ ok: boolean }>> = Extract<Awaited<ReturnType<F>>, { ok: false }>;
type FileInfo = OkOf<Env["fileInfo"]>["value"];
type DirReader = OkOf<Env["openDirReader"]>["value"];
type TextLineReader = OkOf<Env["openTextLineReader"]>["value"];
type BinaryReader = OkOf<Env["openBinaryReader"]>["value"];
type FileWatcher = OkOf<Env["watch"]>["value"];
type FileChange = Parameters<Env["watch"]>[1] extends (change: infer C) => void ? C : never;
type WatchTarget = Parameters<Env["watch"]>[0][number];
type ListFilesOptions = Parameters<NonNullable<Env["listFiles"]>>[1];
type FileListing = OkOf<NonNullable<Env["listFiles"]>>["value"];
type SearchOptions = Parameters<NonNullable<Env["openFileSearch"]>>[1];
type FileSearch = OkOf<NonNullable<Env["openFileSearch"]>>["value"];
type ExecOptions = Parameters<Env["exec"]>[1];
type ExecResult = OkOf<Env["exec"]>["value"];
type ExecFailure = ErrOf<Env["exec"]>["error"];

/** A file environment of folders only, for New sandbox's machine host. */
export class PretendEnv implements ExecutionEnv {
	readonly id = "hatchway-sandboxes:new";
	cwd = "/";

	/** The full path `path` names, or none when it is not a POSIX full path after resolving against `cwd`. */
	#full(path: string): string | undefined {
		const full = path.startsWith("/") ? path : resolvedPath(this.cwd, path);
		if (full === undefined) return undefined;
		const parts = pathParts(full);
		return parts?.rules.system === "posix" ? pathOf(parts) : undefined;
	}

	#refuse<T>(path?: string): Result<T, FileError> {
		return { ok: false, error: new FileError("not_supported", PRETEND_REFUSED, path) };
	}

	async absolutePath(path: string, _context: Context): Promise<Result<string, FileError>> {
		const full = this.#full(path);
		return full === undefined ? this.#refuse(path) : { ok: true, value: full };
	}

	async joinPath(parts: string[], _context: Context): Promise<Result<string, FileError>> {
		let at = this.cwd;
		for (const part of parts) {
			const next = resolvedPath(at, part);
			if (next === undefined) return this.#refuse(part);
			at = next;
		}
		return { ok: true, value: at };
	}

	async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
		return this.absolutePath(path, context);
	}

	async exists(path: string, _context: Context): Promise<Result<boolean, FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		// It knows folders only: every well-formed path is one.
		return { ok: true, value: true };
	}

	async fileInfo(path: string, _context: Context): Promise<Result<FileInfo, FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		return {
			ok: true,
			value: { name: lastName(full) || "/", path: full, kind: "directory", size: 0, mtimeMs: 0 },
		};
	}

	async listDir(path: string, _context: Context): Promise<Result<FileInfo[], FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		return { ok: true, value: [] };
	}

	async createDir(
		path: string,
		_options: { recursive?: boolean } | undefined,
		_context: Context,
	): Promise<Result<void, FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		return { ok: true, value: undefined };
	}

	async remove(
		path: string,
		_options: { recursive?: boolean; force?: boolean } | undefined,
		_context: Context,
	): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
		const listed = await this.listDir(path, context);
		if (!listed.ok) return listed;
		let next: readonly FileInfo[] = listed.value;
		return {
			ok: true,
			value: {
				next: async () => {
					const entries = [...next];
					next = [];
					return { ok: true, value: { entries, done: true } };
				},
				close: async () => {},
			},
		};
	}

	async listFiles(
		path: string,
		_options: ListFilesOptions,
		_context: Context,
	): Promise<Result<FileListing, FileError>> {
		return this.#refuse(path);
	}

	async openFileSearch(
		path: string,
		_options: SearchOptions,
		_context: Context,
	): Promise<Result<FileSearch, FileError>> {
		return this.#refuse(path);
	}

	async watch(
		_targets: readonly WatchTarget[],
		_onChange: (change: FileChange) => void,
		_context: Context,
	): Promise<Result<FileWatcher, FileError>> {
		return this.#refuse();
	}

	async readTextFile(path: string, _context: Context): Promise<Result<string, FileError>> {
		return this.#refuse(path);
	}

	async readTextLines(
		path: string,
		_options: { maxLines?: number } | undefined,
		_context: Context,
	): Promise<Result<string[], FileError>> {
		return this.#refuse(path);
	}

	async readBinaryFile(path: string, _context: Context): Promise<Result<Uint8Array, FileError>> {
		return this.#refuse(path);
	}

	async openTextLineReader(path: string, _context: Context): Promise<Result<TextLineReader, FileError>> {
		return this.#refuse(path);
	}

	async openBinaryReader(
		path: string,
		_options: { noFollow?: boolean } | undefined,
		_context: Context,
	): Promise<Result<BinaryReader, FileError>> {
		return this.#refuse(path);
	}

	async writeFile(path: string, _content: string | Uint8Array, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async appendFile(path: string, _content: string | Uint8Array, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async truncateFile(path: string, _size: number, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async flushFile(path: string, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async flushDir(path: string, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(path);
	}

	async renameFile(sourcePath: string, _destinationPath: string, _context: Context): Promise<Result<void, FileError>> {
		return this.#refuse(sourcePath);
	}

	async createTempDir(_prefix: string | undefined, _context: Context): Promise<Result<string, FileError>> {
		return this.#refuse();
	}

	async createTempFile(
		_options: { prefix?: string; suffix?: string } | undefined,
		_context: Context,
	): Promise<Result<string, FileError>> {
		return this.#refuse();
	}

	async cleanup(_context: Context): Promise<void> {}

	async exec(
		_command: string | readonly string[],
		_options: ExecOptions,
		_context: Context,
	): Promise<Result<ExecResult, ExecFailure>> {
		const error = Object.assign(new Error(PRETEND_REFUSED), { code: "shell_unavailable" as const });
		return { ok: false, error: error as unknown as ExecFailure };
	}
}
