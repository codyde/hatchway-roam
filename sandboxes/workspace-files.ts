// The pretend file system a Workspace thing's connector answers: it knows the repository folder and its parents (they
// exist, are folders, and list each other) so a project's folder and a session's start place there; everything else is
// refused in plain words. Nothing is read, written or run until the session has a sandbox, which is a copy of the
// workspace.

import { type Context, lastName, pathOf, pathParts, resolvedPath } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, FileError, type Result } from "@earendil-works/pi-roam/v1/server";

/** What a refused file or command says: plain, short, and true until the session has a sandbox. */
export const WORKSPACE_REFUSED =
	"A workspace has no files or commands until a session starts. Its sandbox is a copy of the repository.";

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

/** A file environment knowing a workspace's repository folder and its parents; folders only, and no files. */
export class WorkspaceEnv implements ExecutionEnv {
	readonly id = "hatchway-sandboxes:workspace";
	cwd: string;
	readonly #known: ReadonlySet<string>;
	readonly #children: ReadonlyMap<string, readonly string[]>;
	/** Folders made under the scratch root (a session's scratch folder): known once made, never kept. */
	readonly #made = new Set<string>();

	constructor(repoDir: string) {
		this.cwd = repoDir;
		const known = new Set<string>();
		const children = new Map<string, string[]>();
		// Every folder from the root down to the repository folder: a full POSIX path or none.
		const parts = pathParts(repoDir);
		if (parts !== undefined && parts.rules.system === "posix") {
			let at = "/";
			known.add(at);
			for (const name of pathOf(parts).split("/").filter(Boolean)) {
				const next = at === "/" ? `/${name}` : `${at}/${name}`;
				known.add(next);
				const siblings = children.get(at) ?? [];
				siblings.push(name);
				children.set(at, siblings);
				at = next;
			}
		}
		this.#known = known;
		this.#children = children;
	}

	/** The full path `path` names, or none when it is not a POSIX full path after resolving against `cwd`. */
	#full(path: string): string | undefined {
		const full = path.startsWith("/") ? path : resolvedPath(this.cwd, path);
		if (full === undefined) return undefined;
		const parts = pathParts(full);
		return parts?.rules.system === "posix" ? pathOf(parts) : undefined;
	}

	#has(full: string): boolean {
		return this.#known.has(full) || this.#made.has(full);
	}

	#refuse<T>(path?: string): Result<T, FileError> {
		return { ok: false, error: new FileError("not_supported", WORKSPACE_REFUSED, path) };
	}

	#absent<T>(path: string): Result<T, FileError> {
		return {
			ok: false,
			error: new FileError("not_found", `This workspace knows only its repository folder (${this.cwd}).`, path),
		};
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
		return { ok: true, value: this.#has(full) };
	}

	async fileInfo(path: string, _context: Context): Promise<Result<FileInfo, FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		if (!this.#has(full)) return this.#absent(full);
		return {
			ok: true,
			value: { name: lastName(full) || "/", path: full, kind: "directory", size: 0, mtimeMs: 0 },
		};
	}

	async listDir(path: string, _context: Context): Promise<Result<FileInfo[], FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		if (!this.#has(full)) return this.#absent(full);
		const entries: FileInfo[] = (this.#children.get(full) ?? []).map((name) => ({
			name,
			path: full === "/" ? `/${name}` : `${full}/${name}`,
			kind: "directory",
			size: 0,
			mtimeMs: 0,
		}));
		return { ok: true, value: entries };
	}

	async createDir(
		path: string,
		_options: { recursive?: boolean } | undefined,
		_context: Context,
	): Promise<Result<void, FileError>> {
		const full = this.#full(path);
		if (full === undefined) return this.#refuse(path);
		// The scratch root and folders under it: a session's scratch folder is made here when one is picked.
		if (!full.startsWith("/scratch/")) return this.#refuse(path);
		this.#made.add(full);
		const parent = full.slice(0, full.lastIndexOf("/"));
		this.#made.add(parent);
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
		const error = Object.assign(new Error(WORKSPACE_REFUSED), { code: "shell_unavailable" as const });
		return { ok: false, error: error as unknown as ExecFailure };
	}
}
