import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const INSTALL_NOTES = [
  "macOS：下載 `.dmg`，把 Argus 拖進「應用程式」即可。",
  "Windows：下載 `_x64-setup.exe` 執行。安裝檔目前沒有程式碼簽章，若出現「Windows 已保護您的電腦」，請按「其他資訊」→「仍要執行」。",
  "",
  "macOS: download the `.dmg` and drag Argus into Applications.",
  'Windows: download and run the `_x64-setup.exe`. The installer isn\'t code-signed yet; if SmartScreen says "Windows protected your PC", click "More info" → "Run anyway".',
].join("\n");

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 從 CHANGELOG.md 擷取指定版本的段落（不含 `## [...]` 標題行）。
 * 找不到或內容為空時回傳 null。
 */
export function extractChangelogSection(markdown, tagOrVersion) {
  const version = String(tagOrVersion ?? "")
    .trim()
    .replace(/^v/i, "");
  if (!version) return null;

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const heading = new RegExp(`^##\\s+\\[?v?${escapeRegExp(version)}\\]?(?:\\s|$)`, "i");
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;

  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const trimmed = body.join("\n").trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 組合 GitHub Release 說明：對應版本的變更紀錄 + 固定雙語安裝／SmartScreen 說明。
 * 非 tag 觸發（例如 workflow_dispatch）或找不到對應段落時，退回安裝說明。
 */
export function buildReleaseNotes(markdown, tagOrVersion) {
  const section = extractChangelogSection(markdown, tagOrVersion);
  return section ? `${section}\n\n---\n\n${INSTALL_NOTES}` : INSTALL_NOTES;
}

function writeGithubOutput(outputPath, key, value) {
  const delimiter = `ARGUS_EOF_${crypto.randomBytes(8).toString("hex")}`;
  fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  let tag = "";
  let changelogPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../CHANGELOG.md");
  let useGithubOutput = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--github-output") {
      useGithubOutput = true;
    } else if (args[i] === "--changelog" && args[i + 1]) {
      changelogPath = path.resolve(args[++i]);
    } else if (!tag) {
      tag = args[i];
    }
  }

  const markdown = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : "";
  const notes = buildReleaseNotes(markdown, tag);

  if (useGithubOutput) {
    const outputPath = process.env.GITHUB_OUTPUT;
    if (!outputPath) {
      console.error("GITHUB_OUTPUT is not set");
      process.exit(1);
    }
    writeGithubOutput(outputPath, "body", notes);
  } else {
    process.stdout.write(`${notes}\n`);
  }
}
