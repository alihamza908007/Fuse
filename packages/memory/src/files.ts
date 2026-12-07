import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { resolveInsideRoot } from "@fuse/config";

export async function ensureMemoryDirectory(root: string): Promise<{ root: string; created: string[]; existing: string[] }> {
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
		const dirPath = path.join(rootReal, dir);
		try {
			await fs.mkdir(dirPath, { recursive: true });
			created.push(dir);
		} catch {
			existing.push(dir);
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
		const filePath = path.join(rootReal, relativePath);
		try {
			await fs.access(filePath);
			// File already exists - track as existing
			existing.push(relativePath);
		} catch {
			// File does not exist - create it and track as created
			await fs.mkdir(path.dirname(filePath), { recursive: true });
			await fs.writeFile(filePath, getSeedContent(relativePath));
			created.push(relativePath);
		}
	}

	return { root: rootReal, created, existing };
}

function getSeedContent(relativePath: string): string {
	if (relativePath === "index/metadata.json") {
		return JSON.stringify({ schemaVersion: 1, files: {}, embeddingModel: null, embeddingDimension: null }, null, 2);
	}
	if (relativePath === "USER.md") {
		return "---\nname: \nhandles: \npreferences: \n---\n";
	}
	if (relativePath === "MEMORY.md") {
		return "---\nschemaVersion: 1\nfiles: {}\nembeddingModel: null\nembeddingDimension: null\n---\n";
	}
	if (relativePath === "AGENTS.md") {
		return "---\nrules: \n---\n";
	}
	if (relativePath.startsWith("instructions/")) {
		return "---\nstandingInstructions: |\nGeneral guidelines.\n---\n";
	}
	return "---\n---\n";
}

export async function ensureWorkspaceDirectory(root: string): Promise<{ root: string; created: boolean }> {
	const rootReal = await resolveInsideRoot(root, "");
	try {
		await fs.mkdir(rootReal, { recursive: true });
		let stat;
		try {
			stat = await fs.stat(rootReal);
			return { root: rootReal, created: false };
		} catch {
			return { root: rootReal, created: true };
		}
	} catch {
		return { root: rootReal, created: false };
	}
}

export async function listMemoryFiles(root: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
	const rootReal = await resolveInsideRoot(root, "");

	async function walk(dir: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
		const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
		const items = await fs.readdir(dir, { withFileTypes: true });

		for (const item of items) {
			const fullPath = path.join(dir, item.name);

			if (item.isDirectory()) {
				const subFiles = await walk(fullPath);
				entries.push(...subFiles);
			} else if (item.isFile() && item.name.endsWith(".md")) {
				const stat = await fs.stat(fullPath);
				const relPath = path.relative(rootReal, fullPath).replace(path.sep, "/");
				entries.push({ path: relPath, size: stat.size, mtimeMs: stat.mtimeMs });
			}
		}

		return entries;
	}

	return await walk(rootReal);
}

export async function readMemoryFile(root: string, relativePath: string): Promise<{ content: string; mtimeMs: number }> {
	const rootReal = await resolveInsideRoot(root, "");
	const fullPath = path.join(rootReal, relativePath);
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

	const fullPath = path.join(rootReal, normalized);
	const tmpPath = fullPath + `.tmp-${crypto.randomBytes(4).toString("hex")}`;

	try {
		await fs.mkdir(path.dirname(fullPath), { recursive: true });
		await fs.writeFile(tmpPath, content);
		await fs.stat(tmpPath);
		await fs.rename(tmpPath, fullPath);

		const stat = await fs.stat(fullPath);
		return { path: normalized, bytes: stat.size };
	} catch {
		try { await fs.unlink(tmpPath); } catch {}
		throw new Error(`Failed to write memory file: ${relativePath}`);
	}
}