const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { saveAll } = require("./message");

function canOpen(file) {
  const ext = path.extname(file.name).toLowerCase();
  if (ext === ".eml") return true;
  if (ext === ".pdf") return file.content.subarray(0, 5).toString() === "%PDF-";
  return [".txt", ".csv", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext);
}

async function openFile(file, pane, signal) {
  if (!canOpen(file)) return;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lumine-eml-"));
  const target = path.join(dir, file.name);
  const cleanup = async () => {
    await fs.unlink(target).catch(() => {});
    await fs.rmdir(dir).catch(() => {});
  };
  try {
    await saveAll(dir, [file], signal);
    signal.throwIfAborted();
    const choice = lumine.workspace
      .getAvailablePathOpeners(target, { pane, pathKind: "file" })
      .find((entry) => entry.isDefault && !entry.sideEffect);
    if (!choice) throw new Error("No internal viewer is available.");
    const item = await lumine.workspace.open(target, { pane, signal, opener: choice.id });
    if (!item) return cleanup();
    // Copies can outlive the original tab. Release only this generated file.
    const release = () => {
      const remaining = lumine.workspace
        .getPaneItems()
        .find((other) => other !== item && other.getPath?.() === target && !other.isDestroyed?.());
      if (remaining) remaining.onDidDestroy?.(() => setImmediate(release));
      else void cleanup();
    };
    item.onDidDestroy?.(() => setImmediate(release));
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function saveFiles(host, { directory, message, signal, file }) {
  if (file) {
    const { canceled, filePath } = await host.showSaveDialog({
      defaultPath: path.join(directory, file.name),
    });
    if (!canceled && filePath && !signal.aborted)
      await fs.writeFile(filePath, file.content, { mode: 0o600 });
  } else {
    const { canceled, filePaths } = await host.showOpenDialog({
      defaultPath: directory,
      properties: ["openDirectory", "createDirectory"],
    });
    if (!canceled && filePaths?.[0] && !signal.aborted)
      await saveAll(filePaths[0], message.attachments, signal);
  }
}

module.exports = { canOpen, openFile, saveFiles };
