import { readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const AGENTS_MD_MAX_BYTES = 8000;
const SOURCE = /\.(ts|tsx|js|cjs|mjs)$/;
const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;
const APPS = ["@osmo/web", "@osmo/desktop"];

type Workspace = { dir: string; name: string; declared: Set<string>; isPackage: boolean };

function workspaces(): Workspace[] {
  return ["clients", "packages"].flatMap((group) =>
    readdirSync(join(root, group))
      .filter((name) => !(group === "clients" && name === "landing"))
      .filter((name) => statSync(join(root, group, name)).isDirectory())
      .filter((name) => {
        try {
          statSync(join(root, group, name, "package.json"));
          return true;
        } catch {
          return false;
        }
      })
      .map((name) => {
        const dir = join(root, group, name);
        const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        const declared = new Set<string>([
          manifest.name,
          ...Object.keys(manifest.dependencies ?? {}),
          ...Object.keys(manifest.devDependencies ?? {}),
          ...Object.keys(manifest.peerDependencies ?? {}),
        ]);
        return { dir, name: manifest.name as string, declared, isPackage: group === "packages" };
      }),
  );
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "release" || entry.name === "build") return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : SOURCE.test(entry.name) ? [path] : [];
  });
}

function packageOf(specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("@/") || specifier.startsWith("node:")) return undefined;
  if (specifier.startsWith("virtual:") || specifier.startsWith("bun:")) return undefined;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  return builtinModules.includes(name) ? undefined : name;
}

function importViolations(workspace: Workspace): string[] {
  return sources(workspace.dir).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return [...text.matchAll(IMPORT)].flatMap((match) => {
      const specifier = match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";
      const name = packageOf(specifier);
      const where = relative(root, file);
      if (workspace.isPackage && name !== undefined && APPS.includes(name)) return [`${where}: a package imports the app ${name}`];
      if (workspace.isPackage && /(^|\/)clients\//.test(specifier)) return [`${where}: a package imports from clients/ (${specifier})`];
      if (name !== undefined && !workspace.declared.has(name)) return [`${where}: imports ${name}, which ${workspace.name}'s package.json does not declare`];
      return [];
    });
  });
}

const AGENTS_MD_MAX_LINES = 60;

function findAgentDocFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".venv" || entry.name === "dist" || entry.name === "out") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      findAgentDocFiles(full, out);
    } else if (entry.name === "AGENTS.md" || entry.name === "CLAUDE.md") {
      out.push(relative(root, full));
    }
  }
  return out;
}

function agentsViolations(): string[] {
  const issues: string[] = [];
  const rootAgents = join(root, "AGENTS.md");
  try {
    const size = statSync(rootAgents).size;
    if (size > AGENTS_MD_MAX_BYTES) issues.push(`AGENTS.md is ${size} bytes (cap is ${AGENTS_MD_MAX_BYTES})`);
    const lines = readFileSync(rootAgents, "utf8").split("\n").length;
    if (lines > AGENTS_MD_MAX_LINES) issues.push(`AGENTS.md is ${lines} lines (cap is ${AGENTS_MD_MAX_LINES})`);
  } catch {
    issues.push("AGENTS.md is missing at repo root");
  }
  for (const rel of findAgentDocFiles(root)) {
    if (rel !== "AGENTS.md") {
      issues.push(`${rel} is not allowed; keep only a single root AGENTS.md`);
    }
  }
  return issues;
}

const all = workspaces();
const violations = [...all.flatMap(importViolations), ...agentsViolations()];
if (violations.length > 0) {
  console.error(`Architecture check failed:\n${violations.map((line) => `  ${line}`).join("\n")}`);
  process.exit(1);
}
