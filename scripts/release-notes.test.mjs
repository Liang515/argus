import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildReleaseNotes, extractChangelogSection, INSTALL_NOTES } from "./release-notes.mjs";

const SAMPLE = `# Changelog

## [Unreleased]

### Added

- Future item

## [0.1.44] - 2026-12-11

### Added

- Replies sidebar tab
- Inline diff

## [0.1.42] - 2026-12-06

### Fixed

- Idle dot on agy startup
`;

describe("release-notes", () => {
  it("extracts a tagged version section with or without v prefix", () => {
    const fromTag = extractChangelogSection(SAMPLE, "v0.1.44");
    const fromBare = extractChangelogSection(SAMPLE, "0.1.44");
    expect(fromTag).toBe("### Added\n\n- Replies sidebar tab\n- Inline diff");
    expect(fromBare).toBe(fromTag);
  });

  it("extracts the last section in the file", () => {
    expect(extractChangelogSection(SAMPLE, "v0.1.42")).toBe(
      "### Fixed\n\n- Idle dot on agy startup",
    );
  });

  it("returns null for empty or unknown versions", () => {
    expect(extractChangelogSection(SAMPLE, "")).toBeNull();
    expect(extractChangelogSection(SAMPLE, "v9.9.9")).toBeNull();
  });

  it("appends bilingual install instructions and falls back cleanly without a tag", () => {
    const withNotes = buildReleaseNotes(SAMPLE, "v0.1.44");
    expect(withNotes).toContain("Replies sidebar tab");
    expect(withNotes).toContain(INSTALL_NOTES);

    expect(buildReleaseNotes(SAMPLE, "")).toBe(INSTALL_NOTES);
    expect(buildReleaseNotes(SAMPLE, "v0.9.9")).toBe(INSTALL_NOTES);
  });

  it("reads the repository CHANGELOG.md for the current package version", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
    const section = extractChangelogSection(changelog, `v${pkg.version}`);
    expect(section).not.toBeNull();
    expect(section).toContain("- ");
    expect(extractChangelogSection(changelog, "v0.1.44")).toContain("Replies sidebar tab");
  });
});
