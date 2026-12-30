import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { resolveInsideRoot } from "@fuse/config";

export async function ensureMemoryDirectory(root: string): Promise<{ root: string; created: string[]; existing: string[] }> {
	await fs.mkdir(root, { recursive: true });
	const rootReal = await resolveInsideRoot(root, "");
	const dirs = [
		"memory/daily",
		"memory/projects",
		"memory/decisions",
		"memory/preferences",
		"memory/proposed",
		"memory/archived",
		"knowledge/topics",
		"knowledge/people",
		"knowledge/references",
		"skills/imported",
		"instructions",
		"backups/versions",
	];

	const created: string[] = [];
	const existing: string[] = [];

	for (const dir of dirs) {
		const dirPath = await resolveInsideRoot(rootReal, dir);
		try {
			await fs.access(dirPath);
			existing.push(dir);
		} catch {
			try {
				await fs.mkdir(dirPath, { recursive: true });
				created.push(dir);
			} catch (error) {
				throw new Error(`Failed to create memory directory ${dir}: ${error instanceof Error ? error.message : "unknown error"}`);
			}
		}
	}

	// Seed files: check if they exist; if not create them, track as created;
	// if they already exist, track as existing
	const seedFiles = [
		"IDENTITY.md",
		"SOUL.md",
		"USER.md",
		"MEMORY.md",
		"AGENTS.md",
		"instructions/standing-instructions.md",
		"instructions/agent-rules.md",
		"index/metadata.json",
	];

	for (const relativePath of seedFiles) {
		const filePath = await resolveInsideRoot(rootReal, relativePath);
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		try {
			await fs.writeFile(filePath, getSeedContent(relativePath), { flag: "wx" });
			created.push(relativePath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") existing.push(relativePath);
			else throw new Error(`Failed to seed ${relativePath}: ${error instanceof Error ? error.message : "unknown error"}`);
		}
	}

	return { root: rootReal, created, existing };
}

function getSeedContent(relativePath: string): string {
	if (relativePath === "index/metadata.json") {
		return JSON.stringify({ schemaVersion: 1, files: {}, embeddingModel: null, embeddingDimension: null }, null, 2);
	}
	if (relativePath === "USER.md") {
		return "---\nid: user_profile\ntype: user\ntitle: User Profile\ntags: []\nimportance: 1\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# About the user\n\nAdd stable profile details and preferences here.\n";
	}
	if (relativePath === "MEMORY.md") {
		return "---\nid: long_term_memory\ntype: long_term\ntitle: Long-term Memory\ntags: []\nimportance: 1\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Important context\n\nA concise index of stable facts, decisions, lessons and active project links.\n";
	}
	if (relativePath === "AGENTS.md") {
		return "---\nid: agent_rules\ntype: instructions\ntitle: Agent Rules\ntags: []\nimportance: 1\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Rules\n\nAdd durable rules for how FUSE should work with this memory.\n";
	}
	if (relativePath.startsWith("instructions/")) {
		const title = relativePath.endsWith("standing-instructions.md") ? "Standing Instructions" : "Agent Rules";
		return `---\nid: ${relativePath.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}\ntype: instructions\ntitle: ${title}\ntags: []\nimportance: 0.9\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# ${title}\n\nGeneral guidelines.\n`;
	}
	const title = path.basename(relativePath, ".md").replace(/[-_]/g, " ");
	const type = relativePath === "IDENTITY.md" || relativePath === "SOUL.md" ? "identity" : "note";
	return `---\nid: ${relativePath.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}\ntype: ${type}\ntitle: ${title}\ntags: []\nimportance: 0.5\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# ${title}\n\n`;
}

export async function ensureWorkspaceDirectory(root: string): Promise<{ root: string; created: boolean }> {
	let existed = true;
	try { await fs.access(root); } catch { existed = false; }
	await fs.mkdir(root, { recursive: true });
	const rootReal = await resolveInsideRoot(root, "");
	return { root: rootReal, created: !existed };
}

export async function listMemoryFiles(root: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
	const rootReal = await resolveInsideRoot(root, "");

	async function walk(dir: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
		const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
		const items = await fs.readdir(dir, { withFileTypes: true });

		for (const item of items) {
			const fullPath = path.join(dir, item.name);

			if (item.isDirectory()) {
				// Version and rollback snapshots are recovery data, not memory content.
				const relativeDir = path.relative(rootReal, fullPath).split(path.sep).join("/");
				if (relativeDir === "backups") continue;
				const subFiles = await walk(fullPath);
				entries.push(...subFiles);
			} else if (item.isFile() && item.name.endsWith(".md")) {
				const stat = await fs.stat(fullPath);
			const relPath = path.relative(rootReal, fullPath).split(path.sep).join("/");
				entries.push({ path: relPath, size: stat.size, mtimeMs: stat.mtimeMs });
			}
		}

		return entries;
	}

	return await walk(rootReal);
}

export async function readMemoryFile(root: string, relativePath: string): Promise<{ content: string; mtimeMs: number }> {
	const rootReal = await resolveInsideRoot(root, "");
	const fullPath = await resolveInsideRoot(rootReal, relativePath);
	const content = await fs.readFile(fullPath, "utf8");
	const stat = await fs.stat(fullPath);
	return { content, mtimeMs: stat.mtimeMs };
}

export async function writeMemoryFile(root: string, relativePath: string, content: string): Promise<{ path: string; bytes: number }> {
	const rootReal = await resolveInsideRoot(root, "");

	const normalized = relativePath.replace(/\\/g, "/");
	if (normalized.startsWith("../") || normalized.startsWith("/")) {
		throw new Error(`Invalid path: ${relativePath}`);
	}

	const fullPath = await resolveInsideRoot(rootReal, normalized);
	const tmpPath = fullPath + `.tmp-${crypto.randomBytes(4).toString("hex")}`;

	try {
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(tmpPath, content);
		await fs.stat(tmpPath);
		await fs.rename(tmpPath, fullPath);

		const stat = await fs.stat(fullPath);
		return { path: normalized, bytes: stat.size };
	} catch {
		try { await fs.unlink(tmpPath); } catch { /* best-effort cleanup */ }
		throw new Error(`Failed to write memory file: ${relativePath}`);
	}
}
